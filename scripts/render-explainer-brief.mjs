#!/usr/bin/env node
/**
 * Render renders/explainer-brief.json using doorlessai/explainer-video (Three.js + ACES Filmic Physical World
 * + Meta-Interrupt Paper Tear + Vietnamese Edge Neural TTS + Procedural Foley + -14 LUFS FFmpeg Mastering).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const RENDERS_DIR = path.join(ROOT_DIR, 'renders');
const EXPLAINER_ROOT = path.join(os.homedir(), '.cache', 'doorlessai', 'explainer-video');
const SHIM_BIN_DIR = path.join(os.homedir(), '.cache', 'doorlessai', 'bin');
const FFMPEG_STATIC = path.join(ROOT_DIR, 'node_modules', 'ffmpeg-static', 'ffmpeg');
const VENV_PY = path.join(os.homedir(), '.cache', 'voicebox', 'backend', 'venv', 'bin', 'python');

function slugify(str) {
    return String(str || 'explainer')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'explainer';
}

function stripSpeakerTag(text) {
    return String(text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
}

function extractMonumentPhrase(text, fallbackIdx = 0) {
    const clean = stripSpeakerTag(text);
    const numMatch = clean.match(/(\d+(?:[.,]\d+)?\s*(?:%|triệu|tỷ|nghìn|ngàn|năm|giây|phút|giờ|lần)?)/i);
    if (numMatch && numMatch[1] && numMatch[1].trim().length >= 2) {
        return numMatch[1].trim().toUpperCase();
    }
    const kwChecks = [
        [/khủng hoảng|suy thoái/i, 'KHỦNG HOẢNG'],
        [/tái chế|đồ cũ|cũ kỹ/i, 'TÁI CHẾ'],
        [/rủi ro|nguy hiểm|lừa đảo|cảnh báo/i, 'CẢNH BÁO'],
        [/kiểm tra|xác minh|bí quyết/i, 'KIỂM TRA KỸ'],
        [/follow|tạm biệt|hẹn gặp lại/i, 'FOLLOW NGAY'],
        [/ram|bộ nhớ|linh kiện|chip/i, 'LINH KIỆN']
    ];
    for (const [rx, label] of kwChecks) {
        if (rx.test(clean)) return label;
    }
    const words = clean.split(/\s+/).filter(Boolean).slice(0, 3);
    return (words.join(' ') || `PHẦN ${fallbackIdx + 1}`).toUpperCase();
}

function ensureToolchainShims() {
    fs.mkdirSync(SHIM_BIN_DIR, { recursive: true });
    const ffmpegBin = fs.existsSync(FFMPEG_STATIC) ? FFMPEG_STATIC : 'ffmpeg';
    const shimFfmpeg = path.join(SHIM_BIN_DIR, 'ffmpeg');
    if (fs.existsSync(FFMPEG_STATIC)) {
        try {
            if (fs.existsSync(shimFfmpeg)) fs.unlinkSync(shimFfmpeg);
            fs.symlinkSync(FFMPEG_STATIC, shimFfmpeg);
        } catch (_) {}
    }

    const shimFfprobe = path.join(SHIM_BIN_DIR, 'ffprobe');
    const ffprobeScript = `#!/usr/bin/env python3
import re, subprocess, sys, wave

path = sys.argv[-1]
if path.lower().endswith('.wav'):
    with wave.open(path, 'rb') as wf:
        print(f"{wf.getnframes() / float(wf.getframerate() or 48000):.6f}")
        sys.exit(0)
p = subprocess.run([${JSON.stringify(ffmpegBin)}, "-i", path], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
m = re.search(r"Duration:\\s*(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)", p.stderr)
if not m:
    print("0.0")
    sys.exit(0)
h, mn, sec = int(m.group(1)), int(m.group(2)), float(m.group(3))
print(f"{h*3600 + mn*60 + sec:.6f}")
`;
    fs.writeFileSync(shimFfprobe, ffprobeScript, { mode: 0o755 });

    process.env.PATH = `${SHIM_BIN_DIR}:${process.env.PATH || ''}`;
    if (fs.existsSync(VENV_PY)) {
        process.env.EXPLAINER_PYTHON = VENV_PY;
    }
    return {
        ffmpegBin,
        pythonBin: fs.existsSync(VENV_PY) ? VENV_PY : 'python3'
    };
}

function synthesizeVietnameseTimeline(scenes, voice, pythonBin, workDir) {
    const cleanScenes = scenes.map(stripSpeakerTag).filter(Boolean);
    const outFullWav = path.join(workDir, 'voice_full.wav');
    const outSrt = path.join(workDir, 'captions.srt');
    const scriptPy = `
import asyncio, json, os, subprocess, sys, tempfile, wave
import numpy as np
import edge_tts

SR = 48000
GAP_SEC = 0.20

def format_srt(sec):
    ms_total = max(0, int(round(sec * 1000)))
    h = ms_total // 3600000
    m = (ms_total % 3600000) // 60000
    s = (ms_total % 60000) // 1000
    ms = ms_total % 1000
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

async def gen_one(text, voice, out_mp3):
    for attempt in range(2):
        try:
            comm = edge_tts.Communicate(text, voice)
            await asyncio.wait_for(comm.save(out_mp3), timeout=16.0)
            if os.path.exists(out_mp3) and os.path.getsize(out_mp3) > 256:
                return
        except Exception as exc:
            if attempt == 0:
                await asyncio.sleep(0.5)
    # Offline macOS Vietnamese fallback (say -v Linh) -> mp3
    aiff_p = out_mp3 + ".aiff"
    try:
        subprocess.run(["say", "-v", "Linh", "-o", aiff_p, text], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run([ffmpeg_global, "-y", "-i", aiff_p, out_mp3], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        if os.path.exists(aiff_p):
            os.unlink(aiff_p)

async def main():
    global ffmpeg_global
    scenes = json.loads(sys.argv[1])
    voice = sys.argv[2]
    ffmpeg_bin = sys.argv[3]
    ffmpeg_global = ffmpeg_bin
    out_wav = sys.argv[4]
    out_srt = sys.argv[5]

    timeline = []
    all_pcm = []
    srt_lines = []
    cursor = 0.30 # initial tear reveal offset
    all_pcm.append(np.zeros((int(cursor * SR), 2), dtype=np.int16))

    for idx, txt in enumerate(scenes):
        with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tf1:
            mp3_p = tf1.name
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf2:
            wav_p = tf2.name
        try:
            await gen_one(txt, voice, mp3_p)
            subprocess.run([ffmpeg_bin, "-y", "-i", mp3_p, "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le", wav_p], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with wave.open(wav_p, "rb") as wf:
                raw = wf.readframes(wf.getnframes())
                arr = np.frombuffer(raw, dtype=np.int16).reshape(-1, 2)
        finally:
            for p in (mp3_p, wav_p):
                if os.path.exists(p):
                    os.unlink(p)

        dur = max(1.8, len(arr) / float(SR))
        start_s = cursor
        end_s = cursor + dur + GAP_SEC
        timeline.append({"idx": idx, "start": round(start_s, 3), "end": round(end_s, 3), "dur": round(dur + GAP_SEC, 3), "text": txt})

        srt_lines.append(str(idx + 1))
        srt_lines.append(f"{format_srt(start_s)} --> {format_srt(start_s + dur)}")
        srt_lines.append(txt)
        srt_lines.append("")

        all_pcm.append(arr)
        all_pcm.append(np.zeros((int(GAP_SEC * SR), 2), dtype=np.int16))
        cursor = end_s

    tail_pad = np.zeros((int(0.65 * SR), 2), dtype=np.int16)
    all_pcm.append(tail_pad)
    full = np.concatenate(all_pcm, axis=0)
    with wave.open(out_wav, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(full.tobytes())

    with open(out_srt, "w", encoding="utf-8") as sf:
        sf.write("\\n".join(srt_lines))

    print(json.dumps({"totalDuration": round(cursor + 0.55, 3), "scenes": timeline}))

asyncio.run(main())
`;
    const ffmpegBin = fs.existsSync(FFMPEG_STATIC) ? FFMPEG_STATIC : 'ffmpeg';
    const rawOut = execFileSync(
        pythonBin,
        ['-c', scriptPy, JSON.stringify(cleanScenes), voice, ffmpegBin, outFullWav, outSrt],
        { encoding: 'utf8', timeout: 120000 }
    );
    const parsed = JSON.parse(rawOut.trim().split('\n').pop());
    return { ...parsed, voiceWav: outFullWav, srtPath: outSrt };
}

function buildHtmlScene({ title, timeline, totalDuration, aspectRatio }) {
    const foleyEvents = [
        { t: 0.14, sfx: 'paper_flip', gain: 0.9 },
        { t: 0.34, sfx: 'whoosh', gain: 0.85 }
    ];
    timeline.forEach((sc, idx) => {
        const dur = Math.max(1.5, sc.end - sc.start);
        foleyEvents.push({
            t: Number(sc.start.toFixed(2)),
            sfx: idx === 0 ? 'pop' : idx % 2 === 1 ? 'whoosh' : 'click',
            gain: 0.72
        });
        foleyEvents.push({
            t: Number((sc.start + dur * 0.42).toFixed(2)),
            sfx: /(cảnh báo|rủi ro|khủng hoảng|lừa đảo|tái chế)/i.test(sc.text) ? 'sub_drop' : 'marker',
            gain: 0.78
        });
        if (idx === timeline.length - 1) {
            foleyEvents.push({
                t: Number(Math.max(0.5, sc.end - 0.55).toFixed(2)),
                sfx: 'chime',
                gain: 0.85
            });
        }
    });

    const chaptersJson = JSON.stringify(
        timeline.map((sc, i) => ({
            start: i === 0 ? 0 : sc.start,
            end: sc.end,
            title: extractMonumentPhrase(sc.text, i),
            caption: sc.text,
            monument: extractMonumentPhrase(sc.text, i),
            isWarning: /(cảnh báo|rủi ro|khủng hoảng|lừa đảo|tái chế|nguy hiểm)/i.test(sc.text),
            hasNumber: /\d+/.test(sc.text)
        }))
    );
    const eventsJson = JSON.stringify(foleyEvents);

    return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title.replace(/[<>&]/g, '')}</title>
<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
</head>
<body>
<script type="module">
import * as THREE from "three";
import { ExplainerStage } from "/core/runtime/stage.js";
import { clamp, lerp, smoothstep, Easing } from "/core/runtime/motion.js";
import {
  createPhysicalWorld,
  PhysicalMaterials,
  drawMonumentType,
  drawPhysicalCaption,
  drawBoringCorporateSlide,
  drawPaperTearOverlay
} from "/core/runtime/physical-world.js";

const CHAPTERS = ${chaptersJson};
const TOTAL_DUR = ${Number(totalDuration.toFixed(2))};
const st = new ExplainerStage({
  id: "reels-github-3d",
  title: ${JSON.stringify(title)},
  duration: TOTAL_DUR,
  fps: 30,
  aspect: ${JSON.stringify(aspectRatio === '16:9' ? '16:9' : '9:16')},
  bg: "#F2EFE9",
  chapters: CHAPTERS,
  events: ${eventsJson}
});
st.w = st.W;
st.h = st.H;
st.width = st.W;
st.height = st.H;
st.meta.bgm = "editorial_pulse";

// 3D ACES Filmic Physical World ("sunlit-concrete" editorial cinema)
const pw = createPhysicalWorld("sunlit-concrete", { fov: 38, floorY: 0, fogDensity: 0.011 });
const { scene, camera } = pw;

const groupMain = new THREE.Group();
scene.add(groupMain);

// Sculptural Concrete Plinth + Brushed Gold Inlay Ring
const plinthMat = PhysicalMaterials.stone("#DED8CE");
const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 3.0, 0.42, 48), plinthMat);
plinth.position.y = 0.21;
plinth.castShadow = true;
plinth.receiveShadow = true;
groupMain.add(plinth);

const ringMat = PhysicalMaterials.brushedMetal("#EAB308", 0.88, 0.22);
const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(2.45, 0.045, 16, 72), ringMat);
ringMesh.rotation.x = Math.PI / 2;
ringMesh.position.y = 0.44;
ringMesh.castShadow = true;
groupMain.add(ringMesh);

// Central Hero Slab (Smartphone / Hardware Device) + Frosted Glass Screen
const heroGroup = new THREE.Group();
heroGroup.position.set(0, 2.2, 0);
groupMain.add(heroGroup);

const bodyMesh = new THREE.Mesh(
  new THREE.BoxGeometry(1.55, 2.85, 0.18),
  PhysicalMaterials.matteCeramic("#18181B")
);
bodyMesh.castShadow = true;
bodyMesh.receiveShadow = true;
heroGroup.add(bodyMesh);

const screenMesh = new THREE.Mesh(
  new THREE.BoxGeometry(1.40, 2.62, 0.04),
  PhysicalMaterials.glass("#38BDF8", 0.58)
);
screenMesh.position.z = 0.095;
heroGroup.add(screenMesh);

// Orbiting Hardware Modules / Data Slabs casting crisp physical shadows
const modules = [];
for (let i = 0; i < 6; i++) {
  const isAccent = i % 2 === 0;
  const mod = new THREE.Mesh(
    new THREE.BoxGeometry(0.68, 0.36, 0.14),
    isAccent ? PhysicalMaterials.brushedMetal("#F59E0B", 0.85, 0.26) : PhysicalMaterials.stone("#334155")
  );
  mod.castShadow = true;
  mod.receiveShadow = true;
  heroGroup.add(mod);
  modules.push({ mesh: mod, phase: (i / 6) * Math.PI * 2, radius: 1.9 + (i % 2) * 0.45 });
}

// 3D Statistical Column Bars behind the Hero Slab
const barGroup = new THREE.Group();
barGroup.position.set(0, 0.42, -2.1);
scene.add(barGroup);
const bars = [];
[1.3, 2.1, 3.2, 4.4, 2.8].forEach((h, i) => {
  const bMat = i === 3 ? PhysicalMaterials.brushedMetal("#DC2626", 0.72, 0.28) : PhysicalMaterials.stone("#B8B2A6");
  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.58, h, 0.58), bMat);
  bar.position.set((i - 2) * 0.92, h / 2, 0);
  bar.castShadow = true;
  bar.receiveShadow = true;
  barGroup.add(bar);
  bars.push({ mesh: bar, fullH: h });
});

// Crimson Warning Hazard Halo around Plinth
const warnRing = new THREE.Mesh(
  new THREE.TorusGeometry(3.25, 0.06, 16, 64),
  new THREE.MeshStandardMaterial({ color: "#EF4444", roughness: 0.35, metalness: 0.4, emissive: "#991B1B", emissiveIntensity: 0.35 })
);
warnRing.rotation.x = Math.PI / 2;
warnRing.position.y = 0.08;
groupMain.add(warnRing);

function findChapter(t) {
  for (let i = 0; i < CHAPTERS.length; i++) {
    if (t >= CHAPTERS[i].start && t < CHAPTERS[i].end) return { idx: i, ch: CHAPTERS[i] };
  }
  return { idx: CHAPTERS.length - 1, ch: CHAPTERS[CHAPTERS.length - 1] };
}

st.start((t) => {
  const { ctx, W, H, isPortrait } = st;
  const { idx, ch } = findChapter(t);
  const segDur = Math.max(0.5, ch.end - ch.start);
  const p = clamp((t - ch.start) / segDur, 0, 1);
  const entry = Easing.easeOutCubic(clamp(p / 0.24, 0, 1));

  // Motivated Camera Rig orbiting cleanly per beat + subtle shake on warning beats
  const camAngle = (idx * 0.42) + p * 0.28 - 0.55;
  const camDist = isPortrait ? (11.2 - entry * 1.1) : (9.2 - entry * 0.8);
  const shakeX = ch.isWarning && p > 0.36 && p < 0.52 ? Math.sin(t * 75) * 0.14 : 0;
  camera.position.set(
    Math.sin(camAngle) * camDist * 0.58 + shakeX,
    lerp(2.6, 3.6, (idx % 2 === 0 ? p : 1 - p)),
    Math.cos(camAngle) * camDist
  );
  camera.lookAt(0, isPortrait ? 2.15 : 1.9, 0);

  // Animate 3D Props progressively
  heroGroup.rotation.y = t * 0.48 + entry * 0.35;
  heroGroup.position.y = 2.05 + Math.sin(t * 1.8) * 0.12;
  modules.forEach((m, mi) => {
    const a = m.phase + t * 0.72;
    const rad = m.radius * (0.7 + 0.3 * entry);
    m.mesh.position.set(Math.cos(a) * rad, Math.sin(t * 1.6 + mi) * 0.55, Math.sin(a) * rad * 0.65);
    m.mesh.rotation.y = -a;
    m.mesh.rotation.z = Math.sin(t + mi) * 0.18;
  });
  bars.forEach((b, bi) => {
    const bp = Easing.easeOutCubic(clamp((p - bi * 0.05) / 0.35, 0, 1));
    b.mesh.scale.y = Math.max(0.05, bp);
    b.mesh.position.y = (b.fullH * b.mesh.scale.y) / 2;
  });
  warnRing.scale.setScalar(ch.isWarning ? (0.95 + Math.sin(t * 6) * 0.06) : 0.01);
  warnRing.visible = ch.isWarning;

  // Render ACES Filmic 3D stage onto canvas
  pw.renderToStage(st);

  // Highlighted Editorial Badge + Monumental Type (no clutter)
  const monY = isPortrait ? st.safe.top + 38 : st.safe.top + 18;
  const monX = isPortrait ? W * 0.5 : st.safe.left;
  const monAlign = isPortrait ? "center" : "left";
  const monSize = isPortrait ? 92 : 84;
  const monAlpha = smoothstep(0.06, 0.22, p);

  ctx.save();
  ctx.globalAlpha = monAlpha;
  ctx.fillStyle = ch.isWarning ? "#DC2626" : "#EAB308";
  const pillW = isPortrait ? 340 : 280;
  const pillX = isPortrait ? (W - pillW) / 2 : st.safe.left;
  ctx.fillRect(pillX, monY - 34, pillW * entry, 8);
  ctx.restore();

  drawMonumentType(st, {
    text: ch.monument,
    subtext: \`CHƯƠNG \${idx + 1}/\${CHAPTERS.length} · \${ch.isWarning ? "CẢNH BÁO QUAN TRỌNG" : "PHÂN TÍCH THỰC TẾ"}\`,
    x: monX,
    y: monY,
    size: monSize,
    subSize: isPortrait ? 26 : 24,
    align: monAlign,
    color: ch.isWarning ? "#B91C1C" : "#18181B",
    subColor: "#52525B",
    alpha: monAlpha,
    maxWidth: isPortrait ? st.safe.w * 0.9 : W * 0.45
  });

  // Draw subtle progress rail cleanly above captions (no cluttered chrome)
  st.drawChapterRail(t, CHAPTERS, {
    accent: ch.isWarning ? "#DC2626" : "#EAB308",
    track: "rgba(24,24,27,0.12)",
    textColor: "rgba(24,24,27,0.55)",
    activeTextColor: "#18181B",
    height: 6
  });

  // Clean borderless caption matching voiceover timing
  drawPhysicalCaption(st, ch.caption, pw.preset, {
    isLight: true,
    size: isPortrait ? 34 : 30
  });

  // Meta-Interrupt Boring Slide -> Physical Paper-Tear Opening Reveal (0.0s -> 1.15s)
  if (t < 1.15) {
    const tearP = t < 0.26 ? 0 : Easing.easeInOutCubic((t - 0.26) / 0.89);
    drawPaperTearOverlay(ctx, W, H, tearP, (octx, ow, oh) => {
      drawBoringCorporateSlide(octx, ow, oh, {
        title: ${JSON.stringify(title.slice(0, 36))},
        subtitle: "Báo cáo tĩnh • Slide 1 / 42",
        bullets: [
          "• Đừng xem những trang slide chán ngắt này nữa",
          "• Hãy nhìn vào thực tế phía sau dữ liệu"
        ],
        chartProgress: clamp(t / 0.3, 0, 1)
      });
    });
  }
});

window.EXPLAINER_STAGE = st;
window.DUR = TOTAL_DUR;
window.EV = ${eventsJson};
</script>
</body>
</html>`;
}

async function runCli() {
    const args = process.argv.slice(2);
    const getArg = (flag, fallback) => {
        const i = args.indexOf(flag);
        return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
    };

    if (!fs.existsSync(path.join(EXPLAINER_ROOT, 'core/render/render-video.mjs'))) {
        throw new Error(`Chưa thấy runtime explainer-video tại ${EXPLAINER_ROOT}`);
    }

    const briefPath = path.resolve(getArg('--brief', path.join(RENDERS_DIR, 'explainer-brief.json')));
    if (!fs.existsSync(briefPath)) {
        throw new Error(`Không tìm thấy file brief: ${briefPath}`);
    }

    const brief = JSON.parse(fs.readFileSync(briefPath, 'utf8'));
    const title = String(brief.title || 'Explainer 3D Video').trim();
    const aspectRatio = String(brief.aspectRatio || '9:16').trim() === '16:9' ? '16:9' : '9:16';
    const rawScenes = Array.isArray(brief.scenes)
        ? brief.scenes.map((s) => (typeof s === 'string' ? s : s?.text || '')).filter(Boolean)
        : [];
    if (rawScenes.length === 0) {
        throw new Error('Brief chưa có cảnh lời thoại nào.');
    }

    const voice = getArg('--voice', 'vi-VN-HoaiMyNeural');
    const outFile = path.resolve(
        getArg('--out', path.join(RENDERS_DIR, `${slugify(title)}-github-3d.mp4`))
    );
    const outSrt = outFile.replace(/\.mp4$/i, '.srt');

    const { pythonBin } = ensureToolchainShims();
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reels-explainer-build-'));

    try {
        console.log(`1/4 Synthesizing Vietnamese neural voiceover (${voice}) for ${rawScenes.length} scenes...`);
        const ttsInfo = synthesizeVietnameseTimeline(rawScenes, voice, pythonBin, workDir);
        fs.copyFileSync(ttsInfo.srtPath, outSrt);

        console.log(`2/4 Generating Three.js ACES-Filmic film (${ttsInfo.totalDuration}s, ${aspectRatio})...`);
        const htmlPath = path.join(workDir, 'index.html');
        fs.writeFileSync(
            htmlPath,
            buildHtmlScene({
                title,
                timeline: ttsInfo.scenes,
                totalDuration: ttsInfo.totalDuration,
                aspectRatio
            }),
            'utf8'
        );

        console.log('3/4 Mastering Foley SFX + BGM (-9dB ducking) to -14 LUFS...');
        const mixWav = path.join(workDir, 'mix_master.wav');
        const evPath = path.join(workDir, 'events.json');
        const events = [
            { t: 0.14, sfx: 'paper_flip', gain: 0.9 },
            { t: 0.34, sfx: 'whoosh', gain: 0.85 }
        ];
        ttsInfo.scenes.forEach((sc, idx) => {
            const dur = Math.max(1.5, sc.end - sc.start);
            events.push({ t: Number(sc.start.toFixed(2)), sfx: idx === 0 ? 'pop' : 'whoosh', gain: 0.72 });
            events.push({
                t: Number((sc.start + dur * 0.42).toFixed(2)),
                sfx: /(cảnh báo|rủi ro|khủng hoảng|lừa đảo|tái chế)/i.test(sc.text) ? 'sub_drop' : 'marker',
                gain: 0.78
            });
        });
        fs.writeFileSync(evPath, JSON.stringify(events), 'utf8');

        execFileSync(
            pythonBin,
            [
                path.join(EXPLAINER_ROOT, 'core/audio/mix_master.py'),
                '--duration',
                String(ttsInfo.totalDuration),
                '--bgm',
                'editorial_pulse',
                '--events-json',
                evPath,
                '--voice',
                ttsInfo.voiceWav,
                '--out',
                mixWav
            ],
            { stdio: 'pipe', timeout: 120000 }
        );

        console.log(`4/4 Headless Chrome Three.js frame capture -> ${path.basename(outFile)}...`);
        const renderModUrl = pathToFileURL(path.join(EXPLAINER_ROOT, 'core/render/render-video.mjs')).href;
        const { renderExplainer } = await import(renderModUrl);
        await renderExplainer({
            target: htmlPath,
            aspect: aspectRatio,
            fps: 30,
            duration: ttsInfo.totalDuration,
            outMp4: outFile,
            audioPath: mixWav
        });

        const st = fs.statSync(outFile);
        console.log(
            JSON.stringify({
                ok: true,
                filename: path.basename(outFile),
                url: `/renders/${encodeURIComponent(path.basename(outFile))}`,
                srt: path.basename(outSrt),
                sizeBytes: st.size,
                duration: ttsInfo.totalDuration,
                aspectRatio
            })
        );
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}

runCli().catch((err) => {
    console.error('Render Explainer failed:', err?.stack || err?.message || err);
    process.exit(1);
});

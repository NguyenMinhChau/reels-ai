#!/usr/bin/env node
/**
 * Local Studio Server & Voicebox / Explainer-Video Bridge
 * - Zero external npm dependencies (built-in Node.js http/fs/path/child_process)
 * - Binds strictly to 127.0.0.1
 * - Proxies /api/voicebox/* to local Voicebox server (resolving browser CORS)
 * - Exposes /api/local/status, /api/local/renders, and /api/local/explainer-brief
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const RENDERS_DIR = path.join(ROOT_DIR, 'renders');
const PORT = Math.max(1024, Math.min(65535, Number(process.env.PORT) || 4173));
const VOICEBOX_BASE = validateLoopbackUrl(process.env.VOICEBOX_URL || 'http://127.0.0.1:17493');
const VOICEBOX_DIR = path.join(os.homedir(), '.cache', 'voicebox');
const VOICEBOX_PYTHON = path.join(VOICEBOX_DIR, 'backend', 'venv', 'bin', 'python');
const VOICEBOX_DATA_DIR = path.join(os.homedir(), '.local', 'share', 'sh.voicebox.app');
const BRIDGE_TOKEN_FILE = path.join(os.homedir(), '.cache', 'doorlessai', 'bridge-token.txt');
const ALLOWED_VI_VOICES = new Set(['vi-VN-HoaiMyNeural', 'vi-VN-NamMinhNeural']);
let managedVoiceboxProc = null;

function loadOrCreateBridgeToken() {
    const fromEnv = String(process.env.STUDIO_BRIDGE_TOKEN || '').trim();
    if (fromEnv) return fromEnv;
    try {
        if (fs.existsSync(BRIDGE_TOKEN_FILE)) {
            const existing = fs.readFileSync(BRIDGE_TOKEN_FILE, 'utf8').trim();
            if (existing.length >= 8) return existing;
        }
        fs.mkdirSync(path.dirname(BRIDGE_TOKEN_FILE), { recursive: true });
        const generated = crypto.randomBytes(8).toString('hex');
        fs.writeFileSync(BRIDGE_TOKEN_FILE, generated + '\n', { mode: 0o600 });
        return generated;
    } catch (_) {
        return crypto.randomBytes(8).toString('hex');
    }
}
const BRIDGE_TOKEN = loadOrCreateBridgeToken();

function resolveAllowedOrigin(origin) {
    const raw = String(origin || '').trim();
    if (!raw) return '';
    if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(raw)) return raw;
    if (/^https:\/\/(?:reels-[a-z0-9-]+|[a-z0-9-]+-nguyenminhchaus-projects)\.vercel\.app$/i.test(raw)) return raw;
    if (/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(raw)) return raw;
    return '';
}

function applyCorsHeaders(req, res) {
    const allowed = resolveAllowedOrigin(req.headers.origin);
    if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', allowed);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-studio-token');
    }
}

function isTrustedDirectLocal(req) {
    if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) return false;
    const addr = String(req.socket?.remoteAddress || '');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(addr)) return false;
    const origin = String(req.headers.origin || '').trim();
    if (origin && !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin)) return false;
    return true;
}

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.vrm': 'model/gltf-binary'
};

function validateLoopbackUrl(rawUrl) {
    try {
        const u = new URL(String(rawUrl || '').trim());
        if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Invalid protocol');
        if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname)) {
            throw new Error('Only loopback hosts are allowed for local proxy');
        }
        return u.href.replace(/\/+$/, '');
    } catch (_) {
        return 'http://127.0.0.1:17493';
    }
}

function sendJson(res, status, data) {
    const body = JSON.stringify(data, null, 2);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(body);
}

function resolveSafePath(baseDir, urlPath) {
    const cleanRel = decodeURIComponent(String(urlPath || '/').split('?')[0]).replace(/^\/+/, '');
    const target = cleanRel === '' ? 'index.html' : cleanRel;
    if (target.startsWith('.') || target.includes('/.')) return null;
    const resolved = path.resolve(baseDir, target);
    if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) return null;
    return resolved;
}

function readRequestBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error('Payload too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function checkFfmpeg() {
    return new Promise((resolve) => {
        const localStatic = path.join(ROOT_DIR, 'node_modules', 'ffmpeg-static', 'ffmpeg');
        const candidates = [localStatic, 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
        let idx = 0;
        const next = () => {
            if (idx >= candidates.length) return resolve({ installed: false, path: '' });
            const bin = candidates[idx++];
            execFile(bin, ['-version'], { timeout: 2500 }, (err) => {
                if (!err) return resolve({ installed: true, path: bin });
                next();
            });
        };
        next();
    });
}

function checkExplainerSkill() {
    const home = os.homedir();
    const candidates = [
        path.join(home, '.gemini', 'config', 'skills', 'explainer-video'),
        path.join(home, '.agents', 'skills', 'explainer-video'),
        path.join(ROOT_DIR, '.agents', 'skills', 'explainer-video')
    ];
    const runtimeEntry = path.join(home, '.cache', 'doorlessai', 'explainer-video', 'core', 'render', 'render-video.mjs');
    const runtimeInstalled = fs.existsSync(runtimeEntry);
    for (const dir of candidates) {
        if (fs.existsSync(path.join(dir, 'SKILL.md'))) {
            return { installed: true, runtimeInstalled, path: dir };
        }
    }
    return { installed: false, runtimeInstalled, path: '' };
}

async function pingVoicebox() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    try {
        const res = await fetch(`${VOICEBOX_BASE}/v1/audio/voices`, { signal: ctrl.signal });
        if (!res.ok) return { online: false, status: res.status, url: VOICEBOX_BASE, profiles: 0 };
        const data = await res.json().catch(() => ({}));
        const list = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : Array.isArray(data?.profiles) ? data.profiles : [];
        return { online: true, status: res.status, url: VOICEBOX_BASE, profiles: list.length };
    } catch (_) {
        return { online: false, status: 0, url: VOICEBOX_BASE, profiles: 0 };
    } finally {
        clearTimeout(timer);
    }
}

function listRenderFiles() {
    if (!fs.existsSync(RENDERS_DIR)) return [];
    const allowedExt = new Set(['.mp4', '.webm', '.mov', '.wav', '.mp3']);
    return fs
        .readdirSync(RENDERS_DIR, { withFileTypes: true })
        .filter((d) => d.isFile() && allowedExt.has(path.extname(d.name).toLowerCase()))
        .map((d) => {
            const st = fs.statSync(path.join(RENDERS_DIR, d.name));
            return {
                name: d.name,
                url: `/renders/${encodeURIComponent(d.name)}`,
                sizeBytes: st.size,
                updatedAt: st.mtime.toISOString(),
                kind: ['.wav', '.mp3'].includes(path.extname(d.name).toLowerCase()) ? 'audio' : 'video'
            };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function proxyVoicebox(req, res, pathname) {
    const subPath = pathname.replace(/^\/api\/voicebox/, '') || '/';
    const targetUrl = `${VOICEBOX_BASE}${subPath.startsWith('/') ? subPath : `/${subPath}`}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 95000);
    try {
        const method = req.method === 'POST' ? 'POST' : 'GET';
        const body = method === 'POST' ? await readRequestBody(req) : undefined;
        const upstream = await fetch(targetUrl, {
            method,
            headers: method === 'POST' ? { 'Content-Type': req.headers['content-type'] || 'application/json' } : {},
            body,
            signal: ctrl.signal
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, {
            'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
            'Cache-Control': 'no-store'
        });
        res.end(buf);
    } catch (err) {
        sendJson(res, 502, {
            error: `Voicebox proxy could not reach ${VOICEBOX_BASE}: ${err?.message || err}`
        });
    } finally {
        clearTimeout(timer);
    }
}

const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    const pathname = reqUrl.pathname;
    applyCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }

    if ((pathname.startsWith('/api/') || pathname.startsWith('/renders/')) && !isTrustedDirectLocal(req)) {
        const provided = String(req.headers['x-studio-token'] || reqUrl.searchParams.get('token') || '').trim();
        if (!provided || provided !== BRIDGE_TOKEN) {
            return sendJson(res, 401, {
                ok: false,
                error: 'Thiếu hoặc sai Mã PIN Studio Server (x-studio-token).'
            });
        }
    }

    if (pathname === '/api/local/status' && req.method === 'GET') {
        const [ffmpeg, voicebox] = await Promise.all([checkFfmpeg(), pingVoicebox()]);
        const explainerSkill = checkExplainerSkill();
        const renders = listRenderFiles();
        return sendJson(res, 200, {
            server: `http://127.0.0.1:${PORT}`,
            ffmpeg,
            explainerSkill,
            voicebox,
            rendersCount: renders.length
        });
    }

    if (pathname === '/api/local/renders' && req.method === 'GET') {
        return sendJson(res, 200, { renders: listRenderFiles() });
    }

    if (pathname === '/api/local/explainer-brief' && req.method === 'POST') {
        try {
            const raw = await readRequestBody(req, 512 * 1024);
            const payload = JSON.parse(raw.toString('utf8'));
            fs.mkdirSync(RENDERS_DIR, { recursive: true });
            const briefPath = path.join(RENDERS_DIR, 'explainer-brief.json');
            fs.writeFileSync(
                briefPath,
                JSON.stringify(
                    {
                        createdAt: new Date().toISOString(),
                        title: String(payload?.title || '').slice(0, 200),
                        aspectRatio: String(payload?.aspectRatio || '16:9'),
                        style: String(payload?.style || 'explainer-vox'),
                        scenes: Array.isArray(payload?.scenes) ? payload.scenes.slice(0, 30) : []
                    },
                    null,
                    2
                )
            );
            return sendJson(res, 200, { ok: true, path: 'renders/explainer-brief.json' });
        } catch (err) {
            return sendJson(res, 400, { ok: false, error: err?.message || 'Invalid brief JSON' });
        }
    }

    if (pathname === '/api/local/render-explainer' && req.method === 'POST') {
        const scriptPath = path.join(ROOT_DIR, 'scripts', 'render-explainer-brief.mjs');
        if (!fs.existsSync(scriptPath)) {
            return sendJson(res, 404, { ok: false, error: 'Thiếu script render-explainer-brief.mjs' });
        }
        try {
            const raw = await readRequestBody(req, 512 * 1024);
            const payload = JSON.parse(raw.toString('utf8') || '{}');
            fs.mkdirSync(RENDERS_DIR, { recursive: true });
            const briefPath = path.join(RENDERS_DIR, 'explainer-brief.json');
            if (Array.isArray(payload?.scenes) && payload.scenes.length > 0) {
                fs.writeFileSync(
                    briefPath,
                    JSON.stringify(
                        {
                            createdAt: new Date().toISOString(),
                            title: String(payload?.title || '').slice(0, 200),
                            aspectRatio: String(payload?.aspectRatio || '9:16'),
                            style: String(payload?.style || 'explainer-pro'),
                            scenes: payload.scenes.slice(0, 36)
                        },
                        null,
                        2
                    )
                );
            }
            if (!fs.existsSync(briefPath)) {
                return sendJson(res, 400, { ok: false, error: 'Chưa có renders/explainer-brief.json để render.' });
            }
            const voice = ALLOWED_VI_VOICES.has(payload?.voice) ? payload.voice : 'vi-VN-HoaiMyNeural';
            const stdout = await new Promise((resolve, reject) => {
                execFile(
                    process.execPath,
                    [scriptPath, '--brief', briefPath, '--voice', voice],
                    { cwd: ROOT_DIR, timeout: 240000, maxBuffer: 4 * 1024 * 1024 },
                    (err, out, stderr) => {
                        if (err) return reject(new Error((stderr || out || err.message || '').slice(-600)));
                        resolve(out);
                    }
                );
            });
            const lines = String(stdout || '').trim().split('\n').filter(Boolean);
            const parsed = JSON.parse(lines[lines.length - 1] || '{}');
            return sendJson(res, 200, parsed);
        } catch (err) {
            return sendJson(res, 500, { ok: false, error: err?.message || 'Render GitHub 3D explainer failed' });
        }
    }

    if (pathname.startsWith('/api/voicebox')) {
        return proxyVoicebox(req, res, pathname);
    }

    if (pathname === '/api/local/vi-tts' && req.method === 'POST') {
        if (!fs.existsSync(VOICEBOX_PYTHON)) {
            return sendJson(res, 503, { error: 'Chưa tìm thấy Python venv cho Edge TTS.' });
        }
        try {
            const raw = await readRequestBody(req, 128 * 1024);
            const payload = JSON.parse(raw.toString('utf8'));
            const text = String(payload?.text || '').trim().slice(0, 2500);
            if (!text) return sendJson(res, 400, { error: 'Thiếu nội dung lời thoại.' });
            const voice = ALLOWED_VI_VOICES.has(payload?.voice) ? payload.voice : 'vi-VN-HoaiMyNeural';
            const wantJson = String(payload?.format || '').toLowerCase() === 'json';
            const ffmpegInfo = await checkFfmpeg();
            const ffmpegBin = ffmpegInfo.installed ? ffmpegInfo.path : 'ffmpeg';
            const tmpOut = path.join(os.tmpdir(), `reels-vitts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp3`);
            const tmpMeta = `${tmpOut}.json`;
            const pyCode = [
                'import asyncio, inspect, json, os, subprocess, sys, edge_tts',
                'async def try_edge(txt, v, out_p, meta_p):',
                '    kwargs = {}',
                '    try:',
                '        if "boundary" in inspect.signature(edge_tts.Communicate.__init__).parameters:',
                '            kwargs["boundary"] = "WordBoundary"',
                '    except Exception:',
                '        pass',
                '    c = edge_tts.Communicate(txt, v, **kwargs)',
                '    timings = []',
                '    async def _run():',
                '        with open(out_p, "wb") as f:',
                '            async for chunk in c.stream():',
                '                ct = chunk.get("type")',
                '                if ct == "audio" and chunk.get("data"):',
                '                    f.write(chunk["data"])',
                '                elif ct == "WordBoundary":',
                '                    wt = str(chunk.get("text") or "").strip()',
                '                    off = int(chunk.get("offset") or 0)',
                '                    dur = int(chunk.get("duration") or 0)',
                '                    if wt:',
                '                        s = round(off / 10_000_000.0, 3)',
                '                        e = round((off + max(dur, 500_000)) / 10_000_000.0, 3)',
                '                        timings.append({"text": wt, "startSec": s, "endSec": max(s + 0.05, e)})',
                '    await asyncio.wait_for(_run(), timeout=12.0)',
                '    with open(meta_p, "w", encoding="utf-8") as mf:',
                '        json.dump(timings, mf)',
                'async def main():',
                '    txt, v, out_p, meta_p, ff = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]',
                '    for _ in range(2):',
                '        try:',
                '            await try_edge(txt, v, out_p, meta_p)',
                '            if os.path.exists(out_p) and os.path.getsize(out_p) > 128:',
                '                return',
                '        except Exception:',
                '            await asyncio.sleep(0.35)',
                '    aiff_p = out_p + ".aiff"',
                '    try:',
                '        subprocess.run(["say", "-v", "Linh", "-o", aiff_p, txt], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)',
                '        subprocess.run([ff, "-y", "-i", aiff_p, out_p], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)',
                '    finally:',
                '        if os.path.exists(aiff_p): os.unlink(aiff_p)',
                'asyncio.run(main())'
            ].join('\n');
            await new Promise((resolve, reject) => {
                execFile(VOICEBOX_PYTHON, ['-c', pyCode, text, voice, tmpOut, tmpMeta, ffmpegBin], { timeout: 25000 }, (err, _stdout, stderr) => {
                    if (err) return reject(new Error(stderr || err.message));
                    resolve();
                });
            });
            const audioBuf = fs.readFileSync(tmpOut);
            let wordTimings = [];
            try {
                if (fs.existsSync(tmpMeta)) {
                    wordTimings = JSON.parse(fs.readFileSync(tmpMeta, 'utf8'));
                    fs.unlinkSync(tmpMeta);
                }
            } catch (_) {}
            try { fs.unlinkSync(tmpOut); } catch (_) {}
            if (wantJson) {
                return sendJson(res, 200, {
                    audioBase64: audioBuf.toString('base64'),
                    mimeType: 'audio/mpeg',
                    voice,
                    wordTimings: Array.isArray(wordTimings) ? wordTimings : []
                });
            }
            res.writeHead(200, {
                'Content-Type': 'audio/mpeg',
                'Cache-Control': 'no-store'
            });
            return res.end(audioBuf);
        } catch (err) {
            return sendJson(res, 500, { error: err?.message || 'Edge TTS Vietnamese failed' });
        }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' });
    }

    const filePath = resolveSafePath(ROOT_DIR, pathname);
    if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
});

async function ensureVoiceboxStarted() {
    if (process.env.AUTO_START_VOICEBOX === '0') return;
    const status = await pingVoicebox();
    if (status.online) return;
    if (!fs.existsSync(VOICEBOX_PYTHON)) return;
    try {
        fs.mkdirSync(VOICEBOX_DATA_DIR, { recursive: true });
        const vbUrl = new URL(VOICEBOX_BASE);
        const vbPort = vbUrl.port || '17493';
        managedVoiceboxProc = spawn(
            VOICEBOX_PYTHON,
            ['-m', 'backend.main', '--host', vbUrl.hostname, '--port', vbPort, '--data-dir', VOICEBOX_DATA_DIR],
            {
                cwd: VOICEBOX_DIR,
                env: {
                    ...process.env,
                    VOICEBOX_CORS_ORIGINS: process.env.VOICEBOX_CORS_ORIGINS || `http://127.0.0.1:${PORT},http://localhost:${PORT}`
                },
                stdio: ['ignore', 'pipe', 'pipe']
            }
        );
        managedVoiceboxProc.stderr?.on('data', (chunk) => {
            const line = chunk.toString('utf8').trim();
            if (/Uvicorn running|ERROR:/i.test(line)) console.log(`[voicebox] ${line}`);
        });
        managedVoiceboxProc.on('exit', (code) => {
            if (code !== null && code !== 0) {
                console.warn(`[voicebox] exited with code ${code}`);
            }
            managedVoiceboxProc = null;
        });
        console.log(`Starting managed Voicebox backend on ${VOICEBOX_BASE}...`);
    } catch (err) {
        console.warn('Could not auto-start Voicebox backend:', err?.message || err);
    }
}

function shutdownAll() {
    if (managedVoiceboxProc && !managedVoiceboxProc.killed) {
        try {
            managedVoiceboxProc.kill('SIGTERM');
        } catch (_) {}
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500);
}

process.on('SIGINT', shutdownAll);
process.on('SIGTERM', shutdownAll);

server.listen(PORT, '127.0.0.1', () => {
    console.log(`Reels Local Studio Server listening at http://127.0.0.1:${PORT}`);
    console.log(`Voicebox Proxy target: ${VOICEBOX_BASE} -> /api/voicebox/*`);
    console.log(`Local Explainer Renders folder: ${RENDERS_DIR}`);
    console.log(`Remote Bridge PIN (for Mobile/Vercel Tunnel): ${BRIDGE_TOKEN}`);
    ensureVoiceboxStarted();
});

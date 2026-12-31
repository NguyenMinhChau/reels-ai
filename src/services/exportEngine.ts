import type {
  AspectRatio,
  BgmStyle,
  CarouselSlide,
  ExportQuality,
  SceneItem,
  SubtitleStyle,
  VisualStyle
} from '@/types/studio';
import { RATIO_SPECS, getEffectiveSceneDuration, splitCaptionClauses } from '@/lib/utils';
import { renderPostCardFrame, renderVideoFrame, type MediaAssetMap } from './canvasRenderer';
import { createProceduralBgmBuffer, createVoiceMasteringBus } from './ttsEngine';

export function buildSrtFromScenes(scenes: SceneItem[]): string {
  const fmtTime = (sec: number) => {
    const msTotal = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(msTotal / 3600000);
    const m = Math.floor((msTotal % 3600000) / 60000);
    const s = Math.floor((msTotal % 60000) / 1000);
    const ms = msTotal % 1000;
    const p2 = (n: number) => String(n).padStart(2, '0');
    const p3 = (n: number) => String(n).padStart(3, '0');
    return `${p2(h)}:${p2(m)}:${p2(s)},${p3(ms)}`;
  };

  let cursor = 0;
  let index = 1;
  const blocks: string[] = [];

  for (const sc of scenes) {
    const dur = getEffectiveSceneDuration(sc);
    const voiceDur = Math.max(0.5, sc.audioDurationSec || dur);
    const chunks = splitCaptionClauses(sc.text, 10);
    if (chunks.length > 0) {
      const weights = chunks.map((c) => Math.max(4, c.length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let subCursor = cursor;
      chunks.forEach((c, ci) => {
        const span = (voiceDur * 0.96 * weights[ci]) / totalWeight;
        const start = subCursor;
        const end = Math.max(start + 0.2, subCursor + span - 0.02);
        blocks.push(`${index++}\n${fmtTime(start)} --> ${fmtTime(end)}\n${c}\n`);
        subCursor += span;
      });
    }
    cursor += dur;
  }
  return blocks.join('\n');
}

export function createZipBlob(files: Array<{ name: string; content?: string; bytes?: Uint8Array }>): Blob {
  const encoder = new TextEncoder();
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = encoder.encode(f.name);
    const dataBytes = f.bytes ?? encoder.encode(f.content || '');
    const crc = crc32(dataBytes);

    const lh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    new Uint8Array(lh, 30).set(nameBytes);
    locals.push(new Uint8Array(lh), dataBytes);

    const ch = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(ch, 46).set(nameBytes);
    centrals.push(new Uint8Array(ch));

    offset += 30 + nameBytes.length + dataBytes.length;
  }

  const centralSize = centrals.reduce((sum, arr) => sum + arr.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob(
    [...locals, ...centrals, new Uint8Array(eocd)].map((u) => new Uint8Array(u)),
    { type: 'application/zip' }
  );
}

export async function exportPostCardPng(params: {
  aspectRatio: AspectRatio;
  headline: string;
  subheadline?: string;
  body?: string;
  slideIndex?: number;
  totalSlides?: number;
  visualStyle: VisualStyle;
  bgImage?: HTMLImageElement | null;
  watermarkText?: string;
}): Promise<Blob> {
  const spec = RATIO_SPECS[params.aspectRatio];
  const canvas = document.createElement('canvas');
  canvas.width = spec.w * 2;
  canvas.height = spec.h * 2;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D không khả dụng');
  renderPostCardFrame({ ...params, ctx });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Không xuất được PNG'));
    }, 'image/png');
  });
}

export async function exportSlidesZip(params: {
  slides: CarouselSlide[];
  aspectRatio: AspectRatio;
  visualStyle: VisualStyle;
  watermarkText?: string;
  captionText?: string;
  assets: MediaAssetMap;
}): Promise<Blob> {
  const files: Array<{ name: string; content?: string; bytes?: Uint8Array }> = [];
  for (let i = 0; i < params.slides.length; i++) {
    const sl = params.slides[i];
    const bgImg = sl.bgImageUrl ? params.assets.images.get(sl.id) || null : null;
    const pngBlob = await exportPostCardPng({
      aspectRatio: params.aspectRatio,
      headline: sl.headline,
      subheadline: sl.subheadline,
      body: sl.body,
      slideIndex: i,
      totalSlides: params.slides.length,
      visualStyle: params.visualStyle,
      bgImage: bgImg,
      watermarkText: params.watermarkText
    });
    files.push({
      name: `slide-${String(i + 1).padStart(2, '0')}.png`,
      bytes: new Uint8Array(await pngBlob.arrayBuffer())
    });
  }
  if (params.captionText) {
    files.push({ name: 'caption.txt', content: params.captionText });
  }
  return createZipBlob(files);
}

export async function exportVideoRecording(params: {
  scenes: SceneItem[];
  audioBuffers: Map<string, AudioBuffer>;
  assets: MediaAssetMap;
  aspectRatio: AspectRatio;
  quality: ExportQuality;
  title: string;
  visualStyle: VisualStyle;
  subtitleStyle: SubtitleStyle;
  bgmStyle: BgmStyle;
  bgmVolume: number;
  voiceMastering?: boolean;
  customBgmBuffer?: AudioBuffer | null;
  watermarkText?: string;
  onProgress?: (pct: number) => void;
}): Promise<{ blob: Blob; ext: string }> {
  const spec = RATIO_SPECS[params.aspectRatio];
  const scale = params.quality === '1080p' ? 2 : params.quality === '720p' ? 720 / 540 : 1;
  const W = Math.round(spec.w * scale);
  const H = Math.round(spec.h * scale);
  const bitrate = params.quality === '1080p' ? 8_000_000 : params.quality === '720p' ? 4_500_000 : 2_500_000;

  const offCanvas = document.createElement('canvas');
  offCanvas.width = W;
  offCanvas.height = H;
  const offCtx = offCanvas.getContext('2d', { alpha: false });
  if (!offCtx) throw new Error('Không khởi tạo được Canvas xuất video.');

  const totalDuration = params.scenes.reduce(
    (sum, s) => sum + getEffectiveSceneDuration(s),
    0
  );

  const audioCtx = new AudioContext();
  await audioCtx.resume();
  const dest = audioCtx.createMediaStreamDestination();

  // Schedule scene voice audio through ONE shared mastering bus
  const voiceBus = createVoiceMasteringBus(audioCtx, dest, Boolean(params.voiceMastering));
  let cursor = 0;
  const startAt = audioCtx.currentTime + 0.08;
  for (const sc of params.scenes) {
    const dur = getEffectiveSceneDuration(sc);
    const buf = params.audioBuffers.get(sc.id);
    if (buf) {
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(voiceBus);
      src.start(startAt + cursor);
    }
    cursor += dur;
  }

  // Schedule auto-ducked BGM
  const bgmBuf =
    params.bgmStyle === 'custom'
      ? params.customBgmBuffer || null
      : createProceduralBgmBuffer(params.bgmStyle, totalDuration, audioCtx);
  if (bgmBuf) {
    const bgmSrc = audioCtx.createBufferSource();
    bgmSrc.buffer = bgmBuf;
    bgmSrc.loop = true;
    const gain = audioCtx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, params.bgmVolume * 0.45));
    bgmSrc.connect(gain);
    gain.connect(dest);
    bgmSrc.start(startAt);
    bgmSrc.stop(startAt + totalDuration + 0.15);
  }

  const canvasStream = offCanvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks()
  ]);

  const mimeCandidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const recorder = new MediaRecorder(combinedStream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: bitrate
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  return new Promise((resolve, reject) => {
    let raf = 0;
    let stopped = false;

    const cleanup = () => {
      cancelAnimationFrame(raf);
      combinedStream.getTracks().forEach((t) => t.stop());
      audioCtx.close().catch(() => {});
    };

    recorder.onerror = () => {
      cleanup();
      reject(new Error('Lỗi MediaRecorder khi xuất video.'));
    };

    recorder.onstop = () => {
      cleanup();
      const outMime = recorder.mimeType || mimeType || 'video/webm';
      const ext = outMime.includes('mp4') ? 'mp4' : 'webm';
      resolve({ blob: new Blob(chunks, { type: outMime }), ext });
    };

    const t0 = performance.now();
    recorder.start(250);

    const step = () => {
      if (stopped) return;
      const elapsed = (performance.now() - t0) / 1000;
      const clamped = Math.min(totalDuration, elapsed);
      renderVideoFrame({
        ctx: offCtx,
        width: W,
        height: H,
        aspectRatio: params.aspectRatio,
        scenes: params.scenes,
        currentTime: clamped,
        totalDuration,
        title: params.title,
        visualStyle: params.visualStyle,
        subtitleStyle: params.subtitleStyle,
        watermarkText: params.watermarkText,
        assets: params.assets
      });
      params.onProgress?.(Math.min(99, Math.round((clamped / Math.max(0.1, totalDuration)) * 100)));

      if (elapsed >= totalDuration + 0.05) {
        stopped = true;
        params.onProgress?.(100);
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  });
}

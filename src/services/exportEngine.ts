import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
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
import { renderMixedMasterAudioBuffer } from './ttsEngine';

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

async function tryExportViaWebCodecsMp4(params: {
  W: number;
  H: number;
  bitrate: number;
  totalDuration: number;
  masterAudio: AudioBuffer;
  scenes: SceneItem[];
  assets: MediaAssetMap;
  aspectRatio: AspectRatio;
  title: string;
  visualStyle: VisualStyle;
  subtitleStyle: SubtitleStyle;
  watermarkText?: string;
  offCanvas: HTMLCanvasElement;
  offCtx: CanvasRenderingContext2D;
  onProgress?: (pct: number) => void;
}): Promise<{ blob: Blob; ext: string } | null> {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof AudioEncoder === 'undefined' ||
    typeof VideoFrame === 'undefined' ||
    typeof AudioData === 'undefined'
  ) {
    return null;
  }

  const fps = 30;
  const W = params.W & ~1;
  const H = params.H & ~1;
  const sampleRate = params.masterAudio.sampleRate || 48000;
  const numberOfChannels = 2;

  const h264Candidates =
    W * H >= 921600
      ? ['avc1.420028', 'avc1.640028', 'avc1.4d0028']
      : ['avc1.42001f', 'avc1.4d001f', 'avc1.64001f'];

  let chosenVideoCodec: string | null = null;
  for (const codec of h264Candidates) {
    try {
      const sup = await VideoEncoder.isConfigSupported({
        codec,
        width: W,
        height: H,
        bitrate: params.bitrate,
        framerate: fps
      });
      if (sup.supported) {
        chosenVideoCodec = codec;
        break;
      }
    } catch {
      // Ignore unsupported candidate
    }
  }
  if (!chosenVideoCodec) return null;

  try {
    const aSup = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels,
      bitrate: 128_000
    });
    if (!aSup.supported) return null;
  } catch {
    return null;
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: W, height: H },
    audio: { codec: 'aac', numberOfChannels, sampleRate },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset'
  });

  let encodeError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    }
  });
  videoEncoder.configure({
    codec: chosenVideoCodec,
    width: W,
    height: H,
    bitrate: params.bitrate,
    framerate: fps
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    }
  });
  audioEncoder.configure({
    codec: 'mp4a.40.2',
    sampleRate,
    numberOfChannels,
    bitrate: 128_000
  });

  // 1. Encode complete pre-rendered stereo audio buffer directly to AAC frames
  const ch0 = params.masterAudio.getChannelData(0);
  const ch1 = params.masterAudio.numberOfChannels > 1 ? params.masterAudio.getChannelData(1) : ch0;
  const totalSamples = params.masterAudio.length;
  const audioChunkSize = 1024;
  for (let offset = 0; offset < totalSamples; offset += audioChunkSize) {
    if (encodeError) throw encodeError;
    const framesCount = Math.min(audioChunkSize, totalSamples - offset);
    const planar = new Float32Array(framesCount * 2);
    planar.set(ch0.subarray(offset, offset + framesCount), 0);
    planar.set(ch1.subarray(offset, offset + framesCount), framesCount);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: framesCount,
      numberOfChannels: 2,
      timestamp: Math.round((offset / sampleRate) * 1_000_000),
      data: planar
    });
    audioEncoder.encode(audioData);
    audioData.close();
  }
  await audioEncoder.flush();
  audioEncoder.close();

  // 2. Render & encode every video frame cleanly offline-paced (faster than real-time)
  const totalFrames = Math.max(1, Math.ceil(params.totalDuration * fps));
  const frameDurUs = Math.round(1_000_000 / fps);
  for (let f = 0; f < totalFrames; f++) {
    if (encodeError) throw encodeError;
    const t = Math.min(params.totalDuration, f / fps);
    renderVideoFrame({
      ctx: params.offCtx,
      width: W,
      height: H,
      aspectRatio: params.aspectRatio,
      scenes: params.scenes,
      currentTime: t,
      totalDuration: params.totalDuration,
      title: params.title,
      visualStyle: params.visualStyle,
      subtitleStyle: params.subtitleStyle,
      watermarkText: params.watermarkText,
      assets: params.assets
    });
    const vf = new VideoFrame(params.offCanvas, {
      timestamp: f * frameDurUs,
      duration: frameDurUs
    });
    videoEncoder.encode(vf, { keyFrame: f % 60 === 0 });
    vf.close();

    if (f % 8 === 0) {
      params.onProgress?.(Math.min(98, Math.round(((f + 1) / totalFrames) * 100)));
      // Keep UI responsive & prevent encoder queue bloat on mobile
      while (videoEncoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 8));
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  await videoEncoder.flush();
  videoEncoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  params.onProgress?.(100);
  return {
    blob: new Blob([target.buffer], { type: 'video/mp4' }),
    ext: 'mp4'
  };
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
  unlockedAudioCtx?: AudioContext | null;
  onProgress?: (pct: number) => void;
}): Promise<{ blob: Blob; ext: string }> {
  const spec = RATIO_SPECS[params.aspectRatio];
  const scale = params.quality === '1080p' ? 2 : params.quality === '720p' ? 720 / 540 : 1;
  const W = Math.round(spec.w * scale) & ~1;
  const H = Math.round(spec.h * scale) & ~1;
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

  // Pre-mix complete stereo audio track via OfflineAudioContext (immune to mute/suspended state)
  const masterAudio = await renderMixedMasterAudioBuffer({
    scenes: params.scenes,
    audioBuffers: params.audioBuffers,
    bgmStyle: params.bgmStyle,
    bgmVolume: params.bgmVolume,
    voiceMastering: params.voiceMastering,
    customBgmBuffer: params.customBgmBuffer,
    getDuration: getEffectiveSceneDuration
  });

  // Fast-Path 1: Native MP4 (H.264 + AAC) via WebCodecs + mp4-muxer (reliable sound on iOS & Android)
  try {
    const mp4Res = await tryExportViaWebCodecsMp4({
      W,
      H,
      bitrate,
      totalDuration,
      masterAudio,
      scenes: params.scenes,
      assets: params.assets,
      aspectRatio: params.aspectRatio,
      title: params.title,
      visualStyle: params.visualStyle,
      subtitleStyle: params.subtitleStyle,
      watermarkText: params.watermarkText,
      offCanvas,
      offCtx,
      onProgress: params.onProgress
    });
    if (mp4Res) return mp4Res;
  } catch {
    // Fall back gracefully to MediaRecorder if hardware codec rejects configuration
  }

  // Fallback Path 2: Hardened MediaRecorder using pre-mixed masterAudio + silent keepalive
  const ownsCtx = !params.unlockedAudioCtx || params.unlockedAudioCtx.state === 'closed';
  const audioCtx = ownsCtx ? new AudioContext() : params.unlockedAudioCtx!;
  await audioCtx.resume();
  const dest = audioCtx.createMediaStreamDestination();

  const masterSrc = audioCtx.createBufferSource();
  masterSrc.buffer = masterAudio;
  masterSrc.connect(dest);

  // Tiny silent monitor & sub-audible oscillator keepalive so mobile browsers never strip audio track
  const silentMon = audioCtx.createGain();
  silentMon.gain.value = 0.0001;
  masterSrc.connect(silentMon);
  silentMon.connect(audioCtx.destination);

  const osc = audioCtx.createOscillator();
  const oscGain = audioCtx.createGain();
  oscGain.gain.value = 0.00001;
  osc.connect(oscGain);
  oscGain.connect(dest);

  const startAt = audioCtx.currentTime + 0.06;
  masterSrc.start(startAt);
  osc.start(startAt);
  osc.stop(startAt + totalDuration + 0.2);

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
      try { masterSrc.stop(); } catch { /* ignore */ }
      try { osc.stop(); } catch { /* ignore */ }
      combinedStream.getTracks().forEach((t) => t.stop());
      if (ownsCtx) audioCtx.close().catch(() => {});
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

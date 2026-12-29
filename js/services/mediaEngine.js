/* ==========================================================================
   Media & Canvas 9:16 Rendering Engine
   - Precomputed wrapped subtitle chunks (zero per-frame text measurement)
   - Cached Canvas gradients & DOM nodes
   - Safe AudioContext + performance.now() timer fallback (no infinite rAF loop)
   - Real Pause / Resume / Seek scrubbing
   - Cached BGM AudioBuffer + robust MediaRecorder export
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { cleanNarrationText, formatTimeMMSS, hashString, alignWordTimingsToWords } = App.utils;

    const ASPECT_RATIOS = {
        '9:16': { key: '9:16', w: 540, h: 960, label: '9:16 Dọc (TikTok / Reels / Shorts)', safeBottom: 175 },
        '4:5': { key: '4:5', w: 540, h: 675, label: '4:5 Feed (Facebook / Instagram)', safeBottom: 76 },
        '1:1': { key: '1:1', w: 540, h: 540, label: '1:1 Vuông (FB / IG / Threads)', safeBottom: 64 },
        '16:9': { key: '16:9', w: 960, h: 540, label: '16:9 Ngang (YouTube / FB Watch)', safeBottom: 56 }
    };

    let activeAspectRatio = '9:16';
    let CANVAS_W = 540;
    let CANVAS_H = 960;

    const EXPORT_PRESETS = {
        '1080p': { scale: 2, bitrate: 8_000_000, label: 'Full HD 1080p' },
        '720p': { scale: 720 / 540, bitrate: 4_500_000, label: 'HD 720p' },
        '540p': { scale: 1, bitrate: 2_500_000, label: 'Fast 540p' }
    };

    let previewCanvasEl = null;
    let previewCtx = null;
    let canvasEl = null;
    let ctx = null;
    let exportRenderScale = 1;
    let customBgmBuffer = null;
    let customBgmLabel = '';
    let bgmMasterVolume = 0.85;
    let activeSubtitleStyle = 'brand-yellow';
    let timerBadgeEl = null;
    let cachedOverlayGrad = null;
    let cachedFallbackGrad = null;

    // Audio & Playback State
    let studioScenes = [];
    let scenesSignature = '';
    let currentVideoTitle = '';
    let precomputedTitleLines = [];
    let totalDuration = 0;
    let isPlaying = false;
    let isRecording = false;
    let pausedAt = 0;
    let playbackOffset = 0;
    let audioCtx = null;
    let activeAudioSources = [];
    let audioStartTime = 0;
    let perfStartTime = 0;
    let rafId = null;
    let bgTimerId = null;
    let activeRecorder = null;
    let lastFormattedSecond = '';
    let lastProgressEmitMs = 0;
    let playbackRunId = 0;

    const bgmBufferCache = new Map();

    // Callbacks registered by VideoStudio UI
    let callbacks = {
        onProgressUpdate: null,
        onStateChange: null,
        onAudioBlocked: null
    };

    // Unified HTML <audio playsinline> playback channel:
    // - Works natively even when iPhone physical Silent Switch is ON
    // - Uses hardware media volume buttons cleanly on both iOS & Android
    let previewAudioEl = null;
    let silentUnlockWavUrl = null;
    let mixedPreviewCache = { key: '', url: '' };
    let isAudioUnlocked = false;
    let useHtmlAudioClock = false;
    let htmlAudioStarted = false;

    function getSilentUnlockWavUrl() {
        if (silentUnlockWavUrl) return silentUnlockWavUrl;
        try {
            const sampleRate = 8000;
            const numSamples = 800; // 0.1s genuine silent PCM16 WAV
            const buf = new ArrayBuffer(44 + numSamples * 2);
            const view = new DataView(buf);
            const writeStr = (off, s) => {
                for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
            };
            writeStr(0, 'RIFF');
            view.setUint32(4, 36 + numSamples * 2, true);
            writeStr(8, 'WAVE');
            writeStr(12, 'fmt ');
            view.setUint32(16, 16, true);
            view.setUint16(20, 1, true);
            view.setUint16(22, 1, true);
            view.setUint32(24, sampleRate, true);
            view.setUint32(28, sampleRate * 2, true);
            view.setUint16(32, 2, true);
            view.setUint16(34, 16, true);
            writeStr(36, 'data');
            view.setUint32(40, numSamples * 2, true);
            silentUnlockWavUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
            return silentUnlockWavUrl;
        } catch (_) {
            return 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        }
    }

    function encodeAudioBufferToWavBlob(audioBuffer) {
        const sr = audioBuffer.sampleRate || 44100;
        const data = audioBuffer.getChannelData(0);
        const len = data.length;
        const buf = new ArrayBuffer(44 + len * 2);
        const view = new DataView(buf);
        const writeStr = (off, s) => {
            for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
        };
        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + len * 2, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, sr, true);
        view.setUint32(28, sr * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeStr(36, 'data');
        view.setUint32(40, len * 2, true);

        let offset = 44;
        for (let i = 0; i < len; i++) {
            const s = Math.max(-1, Math.min(1, data[i]));
            view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
            offset += 2;
        }
        return new Blob([buf], { type: 'audio/wav' });
    }

    function getOrCreatePreviewAudioEl() {
        if (previewAudioEl) return previewAudioEl;
        if (typeof document === 'undefined' || !global.Audio) return null;
        const el = new global.Audio();
        el.id = 'vs-preview-audio';
        el.setAttribute('playsinline', 'true');
        el.playsInline = true;
        el.preload = 'auto';
        el.style.display = 'none';
        if (document.body) {
            document.body.appendChild(el);
        }
        previewAudioEl = el;
        return el;
    }

    function revokeMixedPreviewCache() {
        if (mixedPreviewCache.url) {
            try {
                URL.revokeObjectURL(mixedPreviewCache.url);
            } catch (_) {}
        }
        mixedPreviewCache = { key: '', url: '' };
    }

    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                isAudioUnlocked = false;
            }
        });
    }

    function bindCanvasElements(canvas, timerBadge, cbs = {}) {
        previewCanvasEl = canvas;
        previewCtx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
        canvasEl = previewCanvasEl;
        ctx = previewCtx;
        exportRenderScale = 1;
        timerBadgeEl = timerBadge || null;
        callbacks = { ...callbacks, ...cbs };
        cachedOverlayGrad = null;
        cachedFallbackGrad = null;
    }

    function getAspectRatioSpec(ratioKey = activeAspectRatio) {
        return ASPECT_RATIOS[ratioKey] || ASPECT_RATIOS['9:16'];
    }

    function setAspectRatio(ratioKey = '9:16') {
        const spec = getAspectRatioSpec(ratioKey);
        activeAspectRatio = spec.key;
        CANVAS_W = spec.w;
        CANVAS_H = spec.h;
        cachedOverlayGrad = null;
        cachedFallbackGrad = null;
        cachedFastFormat = undefined;

        if (previewCanvasEl) {
            previewCanvasEl.width = CANVAS_W;
            previewCanvasEl.height = CANVAS_H;
        }
        if (App.stage3d?.setLogicalViewport) {
            App.stage3d.setLogicalViewport(CANVAS_W, CANVAS_H);
            App.stage3d.setRenderResolution?.(CANVAS_W, CANVAS_H);
        }
        const measureCtx = ctx || document.createElement('canvas').getContext('2d');
        if (measureCtx && currentVideoTitle) {
            measureCtx.font = '800 22px Inter, sans-serif';
            precomputedTitleLines = measureWrappedLines(measureCtx, currentVideoTitle.toUpperCase(), Math.max(300, CANVAS_W - 120)).slice(0, 2);
        }
        if (studioScenes.length > 0) {
            studioScenes.forEach((sc) => {
                sc.precomputedChunks = precomputeSceneSubtitles(
                    sc.text,
                    sc.visualStyle === 'motion' || sc.visualStyle === 'ui-motion' || sc.visualStyle === 'ai-svg'
                );
            });
            renderFrameAtTime(getCurrentTime());
        } else {
            drawPlaceholderCanvas(currentVideoTitle || '');
        }
        return spec;
    }

    function getExportPreset(quality = '1080p', ratioKey = activeAspectRatio) {
        const base = EXPORT_PRESETS[quality] || EXPORT_PRESETS['1080p'];
        const ratio = getAspectRatioSpec(ratioKey);
        const width = Math.round(ratio.w * base.scale);
        const height = Math.round(ratio.h * base.scale);
        return {
            ...base,
            width,
            height,
            aspectRatio: ratio.key
        };
    }

    function beginExportCanvasSession(quality = '1080p') {
        const preset = getExportPreset(quality, activeAspectRatio);
        const offCanvas = document.createElement('canvas');
        offCanvas.width = preset.width;
        offCanvas.height = preset.height;
        const offCtx = offCanvas.getContext('2d', { alpha: false });
        if (offCtx) {
            offCtx.imageSmoothingEnabled = true;
            offCtx.imageSmoothingQuality = 'high';
        }
        const prevCanvas = canvasEl;
        const prevCtx = ctx;
        const prevScale = exportRenderScale;
        const prev3d = App.stage3d?.getStatus?.();

        canvasEl = offCanvas;
        ctx = offCtx || prevCtx;
        exportRenderScale = preset.scale;
        cachedOverlayGrad = null;
        cachedFallbackGrad = null;
        if (prev3d?.ready && App.stage3d?.setRenderResolution) {
            App.stage3d.setLogicalViewport?.(CANVAS_W, CANVAS_H);
            App.stage3d.setRenderResolution(preset.width, preset.height);
        }

        return {
            exportCanvas: offCanvas,
            preset,
            release: () => {
                canvasEl = prevCanvas || previewCanvasEl;
                ctx = prevCtx || previewCtx;
                exportRenderScale = prevScale || 1;
                cachedOverlayGrad = null;
                cachedFallbackGrad = null;
                if (App.stage3d?.setRenderResolution) {
                    App.stage3d.setLogicalViewport?.(CANVAS_W, CANVAS_H);
                    App.stage3d.setRenderResolution(CANVAS_W, CANVAS_H);
                }
            }
        };
    }

    function setCustomBgmBuffer(audioBuffer, label = '') {
        customBgmBuffer = audioBuffer || null;
        customBgmLabel = String(label || '');
        cachedRecordMix = { key: '', buffer: null };
        revokeMixedPreviewCache();
    }

    function setBgmVolume(vol = 0.85) {
        const next = Math.max(0, Math.min(1.5, Number(vol) || 0));
        if (Math.abs(next - bgmMasterVolume) < 0.01) return;
        bgmMasterVolume = next;
        cachedRecordMix = { key: '', buffer: null };
        revokeMixedPreviewCache();
    }

    function setSubtitleStyle(style = 'brand-yellow') {
        activeSubtitleStyle = style || 'brand-yellow';
    }

    function ensureAudioContext() {
        try {
            if (global.navigator?.audioSession && global.navigator.audioSession.type !== 'playback') {
                global.navigator.audioSession.type = 'playback';
            }
        } catch (_) {}

        if (!audioCtx || audioCtx.state === 'closed') {
            const Ctx = global.AudioContext || global.webkitAudioContext;
            audioCtx = new Ctx();
        }
        if (audioCtx.state === 'suspended' || audioCtx.state === 'interrupted') {
            audioCtx.resume().catch(() => {});
        }
        return audioCtx;
    }

    // Must be invoked SYNCHRONOUSLY inside tap/click handlers for mobile iOS & Android
    function unlockAudioSync({ skipHtmlAudio = false } = {}) {
        try {
            if (global.navigator?.audioSession && global.navigator.audioSession.type !== 'playback') {
                global.navigator.audioSession.type = 'playback';
            }
        } catch (_) {}

        const ctxAudio = ensureAudioContext();
        try {
            if (ctxAudio.state === 'suspended' || ctxAudio.state === 'interrupted') {
                ctxAudio.resume().catch(() => {});
            }
            const silentBuf = ctxAudio.createBuffer(1, 1, ctxAudio.sampleRate || 22050);
            const src = ctxAudio.createBufferSource();
            src.buffer = silentBuf;
            src.connect(ctxAudio.destination);
            src.start(0);
        } catch (_) {}

        if (!skipHtmlAudio) {
            const audioEl = getOrCreatePreviewAudioEl();
            if (audioEl && !isPlaying && (!isAudioUnlocked || (audioEl.paused && audioEl.dataset?.kind !== 'mixed'))) {
                try {
                    audioEl.muted = false;
                    audioEl.volume = 1.0;
                    if (!audioEl.src || audioEl.dataset?.kind !== 'mixed') {
                        audioEl.src = getSilentUnlockWavUrl();
                        if (audioEl.dataset) audioEl.dataset.kind = 'silent';
                        const p = audioEl.play();
                        if (p && typeof p.then === 'function') {
                            p.then(() => {
                                isAudioUnlocked = true;
                            }).catch(() => {});
                        } else {
                            isAudioUnlocked = true;
                        }
                    }
                } catch (_) {}
            }
        }
        return ctxAudio;
    }

    function applyEdgeFades(samples, sr, fadeInMs = 20, fadeOutMs = 28) {
        if (!samples || samples.length < 16) return;
        const len = samples.length;
        const inLen = Math.min(Math.floor((sr * fadeInMs) / 1000), Math.floor(len / 4));
        const outLen = Math.min(Math.floor((sr * fadeOutMs) / 1000), Math.floor(len / 4));
        for (let i = 0; i < inLen; i++) {
            samples[i] *= i / inLen;
        }
        for (let i = 0; i < outLen; i++) {
            samples[len - 1 - i] *= i / outLen;
        }
    }

    function normalizeVoiceBuffer(audioBuffer) {
        if (!audioBuffer || audioBuffer.length === 0) return audioBuffer;
        const data = audioBuffer.getChannelData(0);
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
            const v = data[i];
            sumSq += v * v;
            const abs = Math.abs(v);
            if (abs > peak) peak = abs;
        }
        const rms = Math.sqrt(sumSq / data.length);
        // Gentle RMS match across scenes prevents abrupt quiet/loud jumps without boosting breath noise
        if (rms > 0.01 && peak > 0.03) {
            const desiredGain = Math.max(0.90, Math.min(1.35, 0.13 / rms));
            const safePeakGain = Math.min(desiredGain, 0.92 / peak);
            if (Math.abs(safePeakGain - 1.0) > 0.05) {
                for (let i = 0; i < data.length; i++) {
                    data[i] = Math.max(-0.94, Math.min(0.94, data[i] * safePeakGain));
                }
            }
        }
        return audioBuffer;
    }

    function trimAudioSilence(audioBuffer, targetCtx, threshold = 0.0028, keepPadSec = 0.14) {
        if (!audioBuffer || audioBuffer.length === 0) return audioBuffer;
        const sr = audioBuffer.sampleRate;
        const data = audioBuffer.getChannelData(0);
        const len = data.length;

        let start = 0;
        while (start < len && Math.abs(data[start]) < threshold) start++;

        let end = len - 1;
        while (end > start && Math.abs(data[end]) < threshold) end--;

        if (start >= end) {
            applyEdgeFades(data, sr, 20, 28);
            return normalizeVoiceBuffer(audioBuffer);
        }

        const padSamples = Math.floor(sr * keepPadSec);
        const trimStart = Math.max(0, start - padSamples);
        const trimEnd = Math.min(len, end + padSamples + 1);
        const outLen = trimEnd - trimStart;

        if (outLen <= 0 || outLen >= len * 0.96) {
            applyEdgeFades(data, sr, 20, 28);
            return normalizeVoiceBuffer(audioBuffer);
        }

        const outBuf = targetCtx.createBuffer(1, outLen, sr);
        const outData = outBuf.getChannelData(0);
        outData.set(data.subarray(trimStart, trimEnd));
        applyEdgeFades(outData, sr, 22, 32);
        return normalizeVoiceBuffer(outBuf);
    }

    function normalizeToArrayBuffer(rawBuffer) {
        if (!rawBuffer) return null;
        if (ArrayBuffer.isView(rawBuffer)) {
            return rawBuffer.buffer.slice(rawBuffer.byteOffset, rawBuffer.byteOffset + rawBuffer.byteLength);
        }
        return rawBuffer;
    }

    async function decodeTtsToAudioBuffer(rawBuffer, targetCtx, sampleRate = 24000) {
        const ab = normalizeToArrayBuffer(rawBuffer);
        if (!ab || ab.byteLength < 4) return null;

        // Check for WAV, ID3 MP3, raw MPEG MP3 sync, Ogg, FLAC, or MP4/M4A ftyp container headers
        const b = ab.byteLength >= 8 ? new Uint8Array(ab, 0, 8) : new Uint8Array(ab);
        const isRiffWav = b.length >= 4 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46;
        const isId3Mp3 = b.length >= 3 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33;
        const isRawMp3OrAdts = b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0;
        const isOgg = b.length >= 4 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53;
        const isFlac = b.length >= 4 && b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43;
        const isMp4Ftyp = b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
        const isEncodedContainer = isRiffWav || isId3Mp3 || isRawMp3OrAdts || isOgg || isFlac || isMp4Ftyp;

        if (isEncodedContainer) {
            try {
                const decoded = await targetCtx.decodeAudioData(ab.slice(0));
                return trimAudioSilence(decoded, targetCtx);
            } catch (_) {
                // Fall through to raw PCM16 only if not a compressed container
                if (!isRiffWav) return null;
            }
        }

        const evenLength = ab.byteLength - (ab.byteLength % 2);
        if (evenLength <= 0) return null;
        const int16 = new Int16Array(ab, 0, evenLength / 2);
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
            float32[i] = int16[i] / 32768.0;
        }
        const buffer = targetCtx.createBuffer(1, float32.length, sampleRate);
        buffer.getChannelData(0).set(float32);
        return trimAudioSilence(buffer, targetCtx);
    }

    function pcm16ToAudioBuffer(pcmArrayBuffer, targetCtx, sampleRate = 24000) {
        const ab = normalizeToArrayBuffer(pcmArrayBuffer);
        if (!ab || ab.byteLength < 2) return createSilentBuffer(targetCtx, 0.5);
        const evenLength = ab.byteLength - (ab.byteLength % 2);
        const int16 = new Int16Array(ab, 0, evenLength / 2);
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
            float32[i] = int16[i] / 32768.0;
        }
        const buffer = targetCtx.createBuffer(1, float32.length, sampleRate);
        buffer.getChannelData(0).set(float32);
        return buffer;
    }

    // Split an AudioBuffer cleanly into N beat chunks at lowest-energy breath/silence valleys
    function computeSpokenWeight(text) {
        const clean = String(text || '').trim();
        if (!clean) return 1;
        const tokens = clean.split(/\s+/).filter(Boolean);
        let weight = 0;
        for (const rawTok of tokens) {
            const core = rawTok.replace(/[.,!?;:()"'«»…—–-]+/g, '');
            if (!core) continue;
            if (/^\d+(?:[.,]\d+)?$/.test(core)) {
                weight += 1.6 + Math.min(4, core.replace(/[.,]/g, '').length * 0.48);
            } else if (/[A-Z]{2,}/.test(core) && core.length <= 6) {
                weight += 0.9 + core.length * 0.55;
            } else if (/(%|km|tr|triệu|nghìn|giờ|năm|tháng)/i.test(core)) {
                weight += 1.8;
            } else {
                weight += Math.max(0.85, Math.min(1.5, core.length * 0.22));
            }
            if (/[.!?…]$/.test(rawTok)) weight += 2.8;
            else if (/[,;:—–]$/.test(rawTok)) weight += 1.35;
        }
        return Math.max(1, weight);
    }

    function splitAudioBufferIntoBeats(fullBuffer, texts, targetCtx) {
        if (!fullBuffer || !Array.isArray(texts) || texts.length <= 1) {
            return fullBuffer ? [fullBuffer] : [];
        }
        const count = texts.length;
        const sr = fullBuffer.sampleRate;
        const data = fullBuffer.getChannelData(0);
        const totalSamples = data.length;
        const minSegSamples = Math.floor(sr * 0.55);

        const weights = texts.map(computeSpokenWeight);
        const totalWeight = weights.reduce((a, b) => a + b, 0);

        if (totalSamples < minSegSamples * count) {
            const cuts = [0];
            let accW = 0;
            for (let k = 0; k < count - 1; k++) {
                accW += weights[k];
                cuts.push(Math.floor(totalSamples * (accW / totalWeight)));
            }
            cuts.push(totalSamples);
            return texts.map((_, idx) => {
                const start = cuts[idx];
                const len = Math.max(1, cuts[idx + 1] - start);
                const chunkBuf = targetCtx.createBuffer(1, len, sr);
                const out = chunkBuf.getChannelData(0);
                out.set(data.subarray(start, start + len));
                applyEdgeFades(out, sr, idx === 0 ? 16 : 6, idx === count - 1 ? 24 : 6);
                return chunkBuf;
            });
        }

        // 1. Frame-level RMS profile (20ms step) to detect true speech span + genuine silence pauses
        const winSamples = Math.max(1, Math.floor(sr * 0.025));
        const hopSamples = Math.max(1, Math.floor(sr * 0.015));
        const frameRms = [];
        const frameCenter = [];
        for (let s = 0; s + winSamples <= totalSamples; s += hopSamples) {
            let sumSq = 0;
            for (let j = 0; j < winSamples; j++) {
                const v = data[s + j];
                sumSq += v * v;
            }
            frameRms.push(Math.sqrt(sumSq / winSamples));
            frameCenter.push(s + Math.floor(winSamples / 2));
        }

        const sortedRms = frameRms.slice().sort((a, b) => a - b);
        const noiseFloor = sortedRms[Math.floor(sortedRms.length * 0.12)] || 0.002;
        const peakRms = sortedRms[Math.floor(sortedRms.length * 0.90)] || 0.05;
        const quietThresh = Math.max(noiseFloor * 1.9, peakRms * 0.08);

        let speechStart = 0;
        let speechEnd = totalSamples;
        for (let fi = 0; fi < frameRms.length; fi++) {
            if (frameRms[fi] > quietThresh) {
                speechStart = Math.max(0, frameCenter[fi] - Math.floor(sr * 0.06));
                break;
            }
        }
        for (let fi = frameRms.length - 1; fi >= 0; fi--) {
            if (frameRms[fi] > quietThresh) {
                speechEnd = Math.min(totalSamples, frameCenter[fi] + Math.floor(sr * 0.12));
                break;
            }
        }
        if (speechEnd - speechStart < minSegSamples * count) {
            speechStart = 0;
            speechEnd = totalSamples;
        }
        const activeSpan = speechEnd - speechStart;

        // Collect all genuine pause intervals (>= 45ms of low RMS) so cuts snap to natural breaths/clauses
        const pauses = [];
        let runStart = -1;
        for (let fi = 0; fi < frameRms.length; fi++) {
            if (frameRms[fi] <= quietThresh) {
                if (runStart === -1) runStart = fi;
            } else if (runStart !== -1) {
                const durFrames = fi - runStart;
                if (durFrames >= 3) {
                    const midIdx = Math.floor((runStart + fi - 1) / 2);
                    const minRmsInRun = Math.min(...frameRms.slice(runStart, fi));
                    pauses.push({
                        sample: frameCenter[midIdx],
                        durFrames,
                        quietScore: durFrames / (minRmsInRun + 0.002)
                    });
                }
                runStart = -1;
            }
        }

        const avgBeatSamples = activeSpan / count;
        const searchRadius = Math.max(Math.floor(sr * 1.35), Math.floor(avgBeatSamples * 0.62));
        const cutSamples = [0];
        let remainingWeight = totalWeight;

        for (let k = 0; k < count - 1; k++) {
            const curStart = cutSamples[k];
            const remSpan = Math.max(minSegSamples, speechEnd - curStart);
            const expectedSample = curStart + Math.floor(remSpan * (weights[k] / Math.max(1, remainingWeight)));
            remainingWeight -= weights[k];
            const minSample = Math.max(curStart + minSegSamples, expectedSample - searchRadius);
            const maxSample = Math.min(totalSamples - minSegSamples * (count - k - 1), expectedSample + searchRadius);

            let bestSample = Math.min(Math.max(expectedSample, curStart + minSegSamples), totalSamples - 1);

            if (maxSample > minSample) {
                let bestScore = -Infinity;
                for (const p of pauses) {
                    if (p.sample < minSample || p.sample > maxSample) continue;
                    const distNorm = Math.abs(p.sample - expectedSample) / Math.max(1, searchRadius);
                    // Strongly favor true longer sentence/paragraph gaps (~250ms-600ms) over tiny mid-clause breaths
                    const weightedQuiet = Math.pow(p.durFrames, 1.35) * p.quietScore;
                    const score = weightedQuiet * Math.exp(-1.25 * distNorm * distNorm);
                    if (score > bestScore) {
                        bestScore = score;
                        bestSample = p.sample;
                    }
                }
                if (bestScore === -Infinity) {
                    // Fallback fine energy minimum search inside [minSample, maxSample]
                    let minE = Infinity;
                    const fineStep = Math.max(1, Math.floor(winSamples / 2));
                    for (let s = minSample; s < maxSample - winSamples; s += fineStep) {
                        let e = 0;
                        for (let j = 0; j < winSamples; j++) {
                            const v = data[s + j];
                            e += v * v;
                        }
                        if (e < minE) {
                            minE = e;
                            bestSample = s + Math.floor(winSamples / 2);
                        }
                    }
                }
            }
            cutSamples.push(bestSample);
        }
        cutSamples.push(totalSamples);

        return texts.map((_, idx) => {
            const start = cutSamples[idx];
            const end = Math.max(start + 1, cutSamples[idx + 1]);
            const len = Math.min(totalSamples - start, end - start);
            const chunkBuf = targetCtx.createBuffer(1, Math.max(1, len), sr);
            const out = chunkBuf.getChannelData(0);
            out.set(data.subarray(start, start + len));
            applyEdgeFades(out, sr, idx === 0 ? 16 : 6, idx === count - 1 ? 24 : 6);
            return chunkBuf;
        });
    }

    function splitCombinedAudioBuffer(fullBuffer, texts, targetCtx) {
        return splitAudioBufferIntoBeats(fullBuffer, texts, targetCtx);
    }

    function createSilentBuffer(targetCtx, text) {
        const wordCount = String(text || '').split(/\s+/).filter(Boolean).length;
        const estSeconds = Math.max(3.2, wordCount * 0.28);
        return targetCtx.createBuffer(1, Math.ceil(targetCtx.sampleRate * estSeconds), targetCtx.sampleRate);
    }

    function loadImageFromUrl(src, crossOrigin = null, timeoutMs = 10000) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                reject(new Error('Image load timeout'));
            }, timeoutMs);
            if (crossOrigin) img.crossOrigin = crossOrigin;
            img.onload = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(img);
            };
            img.onerror = (e) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(e);
            };
            img.src = src;
        });
    }

    function createIllustratedFallbackCard(sceneIndex, title) {
        const offCanvas = document.createElement('canvas');
        offCanvas.width = CANVAS_W;
        offCanvas.height = CANVAS_H;
        const octx = offCanvas.getContext('2d');

        const palettes = [
            ['#1e1b4b', '#312e81', '#f59e0b'],
            ['#0f172a', '#1e3a8a', '#38bdf8'],
            ['#064e3b', '#065f46', '#34d399'],
            ['#3b0764', '#581c87', '#e879f9'],
            ['#172554', '#1d4ed8', '#fbbf24']
        ];
        const [c1, c2, accent] = palettes[sceneIndex % palettes.length];

        const grad = octx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
        grad.addColorStop(0, c1);
        grad.addColorStop(0.55, c2);
        grad.addColorStop(1, '#090d16');
        octx.fillStyle = grad;
        octx.fillRect(0, 0, CANVAS_W, CANVAS_H);

        octx.save();
        octx.fillStyle = accent;
        octx.globalAlpha = 0.16;
        octx.beginPath();
        octx.arc(270, 340, 190, 0, Math.PI * 2);
        octx.fill();
        octx.beginPath();
        octx.arc(430, 180, 90, 0, Math.PI * 2);
        octx.fill();
        octx.restore();

        octx.fillStyle = 'rgba(255,255,255,0.08)';
        octx.strokeStyle = 'rgba(255,255,255,0.22)';
        octx.lineWidth = 2;
        octx.beginPath();
        octx.roundRect(56, 210, 428, 280, 28);
        octx.fill();
        octx.stroke();

        octx.fillStyle = accent;
        octx.font = '800 22px Inter, sans-serif';
        octx.textAlign = 'center';
        octx.fillText(`CẢNH ${sceneIndex + 1}`, 270, 265);

        octx.fillStyle = '#ffffff';
        octx.font = '700 24px Inter, sans-serif';
        const lines = measureWrappedLines(octx, title || '', 370);
        lines.forEach((l, i) => octx.fillText(l, 270, 325 + i * 34));

        return offCanvas;
    }

    async function searchWikimediaRealMedia(query, usedUrls = null, { signal } = {}) {
        const cleanQuery = String(query || '').trim();
        if (!cleanQuery) return null;
        try {
            const params = new URLSearchParams({
                action: 'query',
                format: 'json',
                formatversion: '2',
                generator: 'search',
                gsrnamespace: '6',
                gsrlimit: '12',
                gsrsearch: `${cleanQuery} -diagram -chart -logo -icon -map -coat -flag filetype:bitmap`,
                prop: 'imageinfo',
                iiprop: 'url|mime|size',
                iiurlwidth: '1080',
                origin: '*'
            });
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 7500);
            const onAbort = () => ctrl.abort();
            if (signal) signal.addEventListener('abort', onAbort, { once: true });

            try {
                const res = await fetch(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, { signal: ctrl.signal });
                if (!res.ok) return null;
                const data = await res.json();
                const pages = Array.isArray(data?.query?.pages) ? data.query.pages : [];
                const badTitleRx = /logo|icon|map|chart|diagram|vector|coat_of_arms|flag|signature|screenshot|text|letter|poster|emblem|seal/i;
                const candidates = [];
                for (const p of pages) {
                    const info = Array.isArray(p?.imageinfo) ? p.imageinfo[0] : null;
                    if (!info) continue;
                    const mime = String(info.mime || '').toLowerCase();
                    if (!mime.startsWith('image/jpeg') && !mime.startsWith('image/png') && !mime.startsWith('image/webp')) continue;
                    if (badTitleRx.test(String(p.title || ''))) continue;
                    if ((info.width || 0) < 600 || (info.height || 0) < 420) continue;
                    const finalUrl = info.thumburl || info.url;
                    if (!finalUrl) continue;
                    if (usedUrls instanceof Set && usedUrls.has(finalUrl)) continue;
                    candidates.push(finalUrl);
                }
                for (const url of candidates) {
                    try {
                        const img = await loadImageFromUrl(url, 'anonymous');
                        if (usedUrls instanceof Set) usedUrls.add(url);
                        return img;
                    } catch (_) {
                        // Try next candidate if thumbnail fails CORS/load
                    }
                }
            } finally {
                clearTimeout(timer);
                if (signal) signal.removeEventListener('abort', onAbort);
            }
        } catch (err) {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        }
        return null;
    }

    async function loadRealMediaForScene(sceneIndex, videoTitle, phraseText, querySpec = null, usedUrls = null, usedPhotoIds = null, { signal } = {}) {
        const queries = [];
        if (querySpec?.specificQuery) queries.push(querySpec.specificQuery);
        if (querySpec?.broadQuery) queries.push(querySpec.broadQuery);
        const directQuery = String(phraseText || videoTitle || '').trim().slice(0, 64);
        if (directQuery && !queries.includes(directQuery)) queries.push(directQuery);

        for (const q of queries) {
            const img = await searchWikimediaRealMedia(q, usedUrls, { signal });
            if (img) return img;
        }
        return createIllustratedFallbackCard(sceneIndex, phraseText || videoTitle);
    }

    function measureWrappedLines(targetCtx, text, maxWidth) {
        const words = String(text || '').split(/\s+/).filter(Boolean);
        if (words.length === 0) return [];
        const lines = [];
        let line = '';
        for (let n = 0; n < words.length; n++) {
            const testLine = line ? `${line} ${words[n]}` : words[n];
            if (targetCtx.measureText(testLine).width > maxWidth && n > 0) {
                lines.push(line);
                line = words[n];
            } else {
                line = testLine;
            }
        }
        if (line) lines.push(line);
        return lines;
    }

    // Precompute subtitle chunks & wrapped lines once per scene build!
    function precomputeSceneSubtitles(text, isMotion = false, wordTimings = null, sceneDuration = 0, speechRate = 1.0) {
        const fullSubText = cleanNarrationText(text);
        const allWords = fullSubText.split(/\s+/).filter(Boolean);
        const chunkSize = 5; // Snappy 5-word Reels captions for fast reading retention
        const rawChunks = [];
        const chunkWordSlices = [];

        for (let i = 0; i < allWords.length; i += chunkSize) {
            const sl = allWords.slice(i, i + chunkSize);
            rawChunks.push(sl.join(' '));
            chunkWordSlices.push({ startWordIdx: i, endWordIdx: i + sl.length - 1, count: sl.length });
        }
        if (rawChunks.length === 0) {
            rawChunks.push(fullSubText || '...');
            chunkWordSlices.push({ startWordIdx: 0, endWordIdx: 0, count: 1 });
        }

        const safeDur = Math.max(0.2, Number(sceneDuration) || 2.5);
        const alignedWords =
            allWords.length > 0 && Array.isArray(wordTimings) && wordTimings.length > 0 && typeof alignWordTimingsToWords === 'function'
                ? alignWordTimingsToWords(allWords, wordTimings, safeDur, speechRate)
                : null;
        const isExactTiming = Boolean(alignedWords && alignedWords.length === allWords.length);

        const measureCtx = ctx || document.createElement('canvas').getContext('2d');
        const ratioSpec = getAspectRatioSpec(activeAspectRatio);
        const maxSubW = Math.max(320, CANVAS_W - (activeAspectRatio === '16:9' ? 140 : 88));

        const weights = rawChunks.map((c) => computeSpokenWeight(c));
        const totalW = weights.reduce((a, b) => a + b, 0) || 1;
        let accW = 0;

        return rawChunks.map((chunkText, cIdx) => {
            let startRatio = accW / totalW;
            accW += weights[cIdx];
            let endRatio = accW / totalW;

            let wordRatios = null;
            if (isExactTiming) {
                const sl = chunkWordSlices[cIdx];
                const firstW = alignedWords[sl.startWordIdx];
                const lastW = alignedWords[sl.endWordIdx];
                if (firstW && lastW) {
                    startRatio = Math.max(0, Math.min(0.99, firstW.startSec / safeDur));
                    endRatio = Math.max(startRatio + 0.02, Math.min(1, lastW.endSec / safeDur));
                    wordRatios = [];
                    for (let wi = sl.startWordIdx; wi <= sl.endWordIdx; wi++) {
                        const aw = alignedWords[wi];
                        wordRatios.push({
                            startRatio: aw ? aw.startSec / safeDur : startRatio,
                            endRatio: aw ? aw.endSec / safeDur : endRatio
                        });
                    }
                }
            }

            const fontSize = isMotion ? (chunkText.length > 26 ? 24 : 27) : chunkText.length > 26 ? 27 : 31;
            const lineHeight = fontSize + 10;
            measureCtx.font = `900 ${fontSize}px Inter, sans-serif`;
            const lines = measureWrappedLines(measureCtx, chunkText, maxSubW);
            const totalHeight = lines.length * lineHeight;
            const bottomMargin = isMotion && activeAspectRatio === '9:16' ? 205 : ratioSpec.safeBottom;
            const startY = CANVAS_H - bottomMargin - totalHeight + fontSize;
            return {
                fontSize,
                lineHeight,
                lines,
                startY,
                startRatio,
                endRatio,
                isExactTiming,
                wordRatios
            };
        });
    }

    function findAudioPivotRatio(audioBuffer, targetRatio = 0.52) {
        const clampedTarget = Math.max(0.28, Math.min(0.78, Number(targetRatio) || 0.52));
        if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function' || audioBuffer.length === 0) {
            return clampedTarget;
        }
        const sr = audioBuffer.sampleRate || 24000;
        const data = audioBuffer.getChannelData(0);
        const total = data.length;
        if (total < sr * 0.9) return clampedTarget;

        const win = Math.max(1, Math.floor(sr * 0.045));
        const expected = Math.floor(total * clampedTarget);
        const radius = Math.floor(total * 0.18);
        const minS = Math.max(Math.floor(total * 0.24), expected - radius);
        const maxS = Math.min(Math.floor(total * 0.82) - win, expected + radius);
        if (maxS <= minS) return clampedTarget;

        let bestSample = expected;
        let minEnergy = Infinity;
        const step = Math.max(1, Math.floor(win / 2));
        for (let s = minS; s <= maxS; s += step) {
            let energy = 0;
            for (let j = 0; j < win; j++) {
                const v = data[s + j];
                energy += v * v;
            }
            if (energy < minEnergy) {
                minEnergy = energy;
                bestSample = s + Math.floor(win / 2);
            }
        }
        return Math.max(0.24, Math.min(0.84, bestSample / total));
    }

    function computeAudioEnvelope(audioBuffer, durationSec = 2.5) {
        const safeDur = Math.max(0.8, Number(durationSec) || audioBuffer?.duration || 2.5);
        const bins = Math.max(72, Math.min(240, Math.round(safeDur * 30)));
        if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function' || audioBuffer.length === 0) {
            return { env: new Float32Array(bins), visemes: new Uint8Array(bins) };
        }
        const data = audioBuffer.getChannelData(0);
        const raw = new Float32Array(bins);
        const zcr = new Float32Array(bins);
        const step = Math.max(1, Math.floor(data.length / bins));
        for (let b = 0; b < bins; b++) {
            const start = b * step;
            const end = Math.min(data.length, start + step);
            let sumSq = 0;
            let crossings = 0;
            let prev = start < end ? data[start] : 0;
            for (let i = start; i < end; i++) {
                const s = data[i];
                sumSq += s * s;
                if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) crossings++;
                prev = s;
            }
            const len = Math.max(1, end - start);
            raw[b] = Math.sqrt(sumSq / len);
            zcr[b] = crossings / len;
        }
        const sorted = Array.from(raw).sort((a, b) => a - b);
        const floor = sorted[Math.floor(sorted.length * 0.14)] || 0;
        const peak = sorted[Math.floor(sorted.length * 0.93)] || 0;
        const span = Math.max(0.03, peak - floor);

        // Viseme codes: 0=closed/rest, 1=soft murmur, 2=wide open (A), 3=rounded (O/U), 4=spread teeth (E/I)
        const env = new Float32Array(bins);
        const visemes = new Uint8Array(bins);
        for (let b = 0; b < bins; b++) {
            const norm = Math.max(0, Math.min(1, (raw[b] - floor * 1.08) / span));
            const prevEnv = b > 0 ? env[b - 1] : norm;
            const val = prevEnv * 0.18 + norm * 0.82;
            env[b] = val;

            const z = zcr[b];
            if (val < 0.09) {
                visemes[b] = 0;
            } else if (val > 0.56) {
                visemes[b] = z < 0.085 ? 3 : 2;
            } else if (val > 0.24) {
                visemes[b] = z > 0.155 ? 4 : (z < 0.07 ? 3 : 2);
            } else {
                visemes[b] = z > 0.14 ? 4 : 1;
            }
        }
        return { env, visemes };
    }

    function setScenes(scenes, videoTitle = '') {
        stopPlayback({ resetToZero: false });
        revokeMixedPreviewCache();
        if (previewAudioEl && previewAudioEl.dataset) {
            previewAudioEl.dataset.kind = '';
        }
        currentVideoTitle = String(videoTitle || '').trim();
        const measureCtx = ctx || document.createElement('canvas').getContext('2d');
        measureCtx.font = '800 22px Inter, sans-serif';
        precomputedTitleLines = currentVideoTitle
            ? measureWrappedLines(measureCtx, currentVideoTitle.toUpperCase(), 420).slice(0, 2)
            : [];

        studioScenes = (scenes || []).map((scene) => {
            const dur = Number.isFinite(scene.duration) ? scene.duration : 2.0;
            const rate = Number(scene.playbackRate || scene.speechRate || 1.0) || 1.0;
            const analysis = computeAudioEnvelope(scene.audioBuffer, dur);
            return {
                ...scene,
                precomputedChunks: precomputeSceneSubtitles(
                    scene.text,
                    scene.visualStyle === 'motion' || scene.visualStyle === 'ui-motion' || scene.visualStyle === 'ai-svg',
                    scene.wordTimings || null,
                    dur,
                    rate
                ),
                audioEnvelope: analysis.env,
                audioVisemes: analysis.visemes
            };
        });
        totalDuration = studioScenes.reduce((sum, s) => sum + (Number.isFinite(s.duration) ? s.duration : 2.0), 0);
        scenesSignature = hashString(
            studioScenes
                .map((s) => `${s.text}|${(s.duration || 0).toFixed(3)}|${s.playbackRate || s.speechRate || 1}|${s.audioBuffer?.length || 0}`)
                .join('||')
        );
        pausedAt = 0;
        playbackOffset = 0;
        cachedRecordMix = { key: '', buffer: null };
        lastFormattedSecond = '';
        updateTimerText(0);
        if (studioScenes.some((s) => s.visualStyle === 'rough-sketch') && typeof global.rough === 'undefined') {
            loadOptionalExternalScript('https://cdn.jsdelivr.net/npm/roughjs@4.6.6/bundled/rough.js', 5000);
        }
        if (studioScenes.length > 0) {
            renderFrameAtTime(0);
        }
        if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
    }

    function getScenes() {
        return studioScenes;
    }

    function getTotalDuration() {
        return totalDuration;
    }

    function getPlaybackState() {
        return {
            isPlaying,
            isRecording,
            currentTime: getCurrentTime(),
            totalDuration
        };
    }

    function getCurrentTime() {
        if (!isPlaying) return pausedAt;
        if (useHtmlAudioClock && previewAudioEl && !previewAudioEl.error) {
            if (previewAudioEl.ended) return totalDuration;
            const mediaTime = previewAudioEl.currentTime;
            if (htmlAudioStarted && !previewAudioEl.paused && previewAudioEl.readyState >= 2 && Number.isFinite(mediaTime)) {
                return Math.min(totalDuration, Math.max(0, mediaTime));
            }
            // Wait at playbackOffset until HTMLAudioElement actually starts playing so canvas never runs ahead of voice!
            return playbackOffset;
        }
        const wallElapsed = Math.max(0, (performance.now() - perfStartTime) / 1000);
        let elapsed = wallElapsed;
        if (!useHtmlAudioClock && audioCtx && audioCtx.state === 'running') {
            const audioElapsed = Math.max(0, audioCtx.currentTime - audioStartTime);
            // Guard against frozen OS/mobile AudioContext clock stuck at 0 while claiming state==='running'
            if (audioElapsed > 0.02 || wallElapsed < 0.25) {
                elapsed = Math.abs(wallElapsed - audioElapsed) > 0.45 && audioElapsed <= 0.05 ? wallElapsed : audioElapsed;
            }
        }
        return Math.min(totalDuration, Math.max(0, playbackOffset + elapsed));
    }

    function drawPlaceholderCanvas(title) {
        if (!ctx) return;
        if (typeof ctx.setTransform === 'function') {
            ctx.setTransform(exportRenderScale, 0, 0, exportRenderScale, 0, 0);
        }
        const cx = CANVAS_W / 2;
        const cy = CANVAS_H * 0.40;
        const grad = ctx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
        grad.addColorStop(0, '#1c1917');
        grad.addColorStop(0.5, '#292524');
        grad.addColorStop(1, '#12100e');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

        ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.min(CANVAS_W, CANVAS_H) * 0.17, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#facc15';
        ctx.font = '900 22px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`CHUYỆN GÌ CŨNG KỂ • ${activeAspectRatio}`, cx, cy + 8);

        ctx.fillStyle = '#fffdf8';
        ctx.font = '700 24px Inter, sans-serif';
        const lines = measureWrappedLines(
            ctx,
            title || 'Bấm "Tạo Video & Giọng Đọc" để bắt đầu',
            Math.max(300, CANVAS_W - 100)
        );
        lines.forEach((l, i) => ctx.fillText(l, cx, cy + 110 + i * 34));
    }

    function drawMediaElementWithMotion(mediaEl, progress, motionType = 'zoomIn', alpha = 1, fallbackImg = null) {
        if (!ctx) return;
        const isVideo = Boolean(mediaEl && typeof mediaEl.readyState === 'number');
        const activeMedia = isVideo
            ? (mediaEl.readyState >= 2 ? mediaEl : fallbackImg)
            : mediaEl;
        if (!activeMedia) return;

        const activeIsVid = Boolean(typeof activeMedia.readyState === 'number');
        const imgW = activeIsVid ? (activeMedia.videoWidth || CANVAS_W) : (activeMedia.naturalWidth || activeMedia.width || CANVAS_W);
        const imgH = activeIsVid ? (activeMedia.videoHeight || CANVAS_H) : (activeMedia.naturalHeight || activeMedia.height || CANVAS_H);
        const baseScale = Math.max(CANVAS_W / Math.max(1, imgW), CANVAS_H / Math.max(1, imgH));

        let scale = baseScale * 1.04;
        let offsetX = 0;

        const handheldSwayX = Math.sin(progress * Math.PI * 3) * (activeIsVid ? 1.5 : 5);
        const handheldSwayY = Math.cos(progress * Math.PI * 2) * (activeIsVid ? 1.5 : 4);

        if (motionType === 'zoomIn') {
            scale = baseScale * (1.02 + progress * (activeIsVid ? 0.04 : 0.1));
        } else if (motionType === 'zoomOut') {
            scale = baseScale * ((activeIsVid ? 1.06 : 1.12) - progress * (activeIsVid ? 0.04 : 0.1));
        } else if (motionType === 'panRight') {
            scale = baseScale * 1.09;
            offsetX = (progress - 0.5) * 26;
        } else if (motionType === 'panLeft') {
            scale = baseScale * 1.09;
            offsetX = (0.5 - progress) * 26;
        }

        const drawW = imgW * scale;
        const drawH = imgH * scale;
        const drawX = (CANVAS_W - drawW) / 2 + offsetX + handheldSwayX;
        const drawY = (CANVAS_H - drawH) / 2 + handheldSwayY;

        ctx.save();
        ctx.globalAlpha = alpha;
        try {
            ctx.drawImage(activeMedia, drawX, drawY, drawW, drawH);
        } catch (drawErr) {
            console.debug('Media drawImage fallback:', drawErr?.message || drawErr);
            if (fallbackImg && fallbackImg !== activeMedia) {
                try {
                    ctx.drawImage(fallbackImg, 0, 0, CANVAS_W, CANVAS_H);
                } catch (fbErr) {
                    console.debug('Fallback image draw failed:', fbErr?.message || fbErr);
                }
            }
        }
        ctx.restore();
    }

    function drawImageWithMotion(img, progress, motionType = 'zoomIn', alpha = 1) {
        return drawMediaElementWithMotion(img, progress, motionType, alpha, null);
    }

    function computeVideoPlaybackPlan(videoEl, sceneProgress, sceneDur) {
        const vDur = Number.isFinite(videoEl?.duration) && videoEl.duration > 0.2 ? videoEl.duration : Math.max(1, sceneDur || 3);
        const safeDur = Math.max(0.2, sceneDur || 3);
        const p = Math.max(0, Math.min(1, sceneProgress || 0));
        const maxClipPos = Math.max(0.05, vDur - 0.04);

        if (safeDur <= vDur) {
            return { targetTime: Math.min(maxClipPos, p * safeDur), desiredRate: 1.0, reverseLeg: false };
        }
        // Within 18% overrun, gentle 0.85x-1.0x retiming stays smooth with zero jump or ping-pong
        if (safeDur <= vDur * 1.18) {
            return {
                targetTime: Math.min(maxClipPos, p * maxClipPos),
                desiredRate: Math.max(0.85, Math.min(1.0, vDur / safeDur)),
                reverseLeg: false
            };
        }
        // For longer voiceover, smooth ping-pong forward/reverse keeps 1.0x motion fluidity with zero hard cuts
        const rawTime = p * safeDur;
        const cycle = Math.floor(rawTime / maxClipPos);
        const phase = rawTime - cycle * maxClipPos;
        const reverseLeg = cycle % 2 === 1;
        return {
            targetTime: Math.max(0, Math.min(maxClipPos, reverseLeg ? maxClipPos - phase : phase)),
            desiredRate: 1.0,
            reverseLeg
        };
    }

    function computeVideoTargetTime(videoEl, sceneProgress, sceneDur) {
        return computeVideoPlaybackPlan(videoEl, sceneProgress, sceneDur).targetTime;
    }

    function pauseAllSceneVideos(exceptVideoEl = null) {
        for (const sc of studioScenes) {
            if (sc?.videoEl && sc.videoEl !== exceptVideoEl && !sc.videoEl.paused) {
                try {
                    sc.videoEl.pause();
                } catch (_) {}
            }
        }
    }

    function hasVideoClipScenes() {
        return studioScenes.some((sc) => Boolean(sc?.videoEl));
    }

    function syncVideoToSceneProgress(videoEl, sceneProgress, sceneDur) {
        if (!videoEl || typeof videoEl.readyState !== 'number' || videoEl.readyState < 1) return;
        const { targetTime, desiredRate, reverseLeg } = computeVideoPlaybackPlan(videoEl, sceneProgress, sceneDur);
        if (isPlaying && !isRecording && !reverseLeg) {
            pauseAllSceneVideos(videoEl);
            if (Math.abs((videoEl.playbackRate || 1) - desiredRate) > 0.03) {
                try {
                    videoEl.playbackRate = desiredRate;
                } catch (_) {}
            }
            if (Math.abs((videoEl.currentTime || 0) - targetTime) > 0.16) {
                try {
                    videoEl.currentTime = targetTime;
                } catch (_) {}
            }
            if (videoEl.paused && typeof videoEl.play === 'function') {
                try {
                    const p = videoEl.play();
                    if (p && typeof p.catch === 'function') p.catch(() => {});
                } catch (_) {}
            }
            return;
        }
        if (!videoEl.paused) {
            try {
                videoEl.pause();
            } catch (_) {}
        }
        if (Math.abs((videoEl.currentTime || 0) - targetTime) > (reverseLeg && isPlaying ? 0.025 : 0.05)) {
            try {
                videoEl.currentTime = targetTime;
            } catch (_) {}
        }
    }

    function syncVideoElementSeek(videoEl, targetTime, timeoutMs = 600) {
        if (!videoEl || typeof videoEl.readyState !== 'number' || videoEl.readyState < 1) {
            return Promise.resolve();
        }
        if (!videoEl.paused) {
            try {
                videoEl.pause();
            } catch (_) {}
        }
        if (Math.abs((videoEl.currentTime || 0) - targetTime) <= 0.025 && videoEl.readyState >= 2) {
            return Promise.resolve();
        }
        return new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                videoEl.removeEventListener('seeked', finish);
                resolve();
            };
            const timer = setTimeout(finish, timeoutMs);
            videoEl.addEventListener('seeked', finish, { once: true });
            try {
                videoEl.currentTime = targetTime;
            } catch (_) {
                finish();
            }
        });
    }

    async function syncActiveVideoForExportAtTime(elapsed) {
        if (studioScenes.length === 0) return;
        let acc = 0;
        let activeIdx = 0;
        let sceneProgress = 0;
        for (let i = 0; i < studioScenes.length; i++) {
            const dur = studioScenes[i].duration;
            if (elapsed >= acc && elapsed < acc + dur) {
                activeIdx = i;
                sceneProgress = (elapsed - acc) / dur;
                break;
            }
            acc += dur;
            if (i === studioScenes.length - 1) {
                activeIdx = i;
                sceneProgress = 1;
            }
        }
        const cur = studioScenes[activeIdx];
        if (cur?.videoEl) {
            const targetTime = computeVideoTargetTime(cur.videoEl, sceneProgress, cur.duration);
            await syncVideoElementSeek(cur.videoEl, targetTime);
        }
        if (sceneProgress < 0.14 && activeIdx > 0) {
            const prev = studioScenes[activeIdx - 1];
            if (prev?.videoEl && prev.videoEl !== cur?.videoEl) {
                const prevEnd = computeVideoTargetTime(prev.videoEl, 1, prev.duration);
                await syncVideoElementSeek(prev.videoEl, prevEnd, 140);
            }
        }
    }

    function updateTimerText(elapsed) {
        if (!timerBadgeEl) return;
        const formatted = `${formatTimeMMSS(elapsed)} / ${formatTimeMMSS(totalDuration)}`;
        if (formatted !== lastFormattedSecond) {
            lastFormattedSecond = formatted;
            timerBadgeEl.textContent = formatted;
        }
    }

    function sampleSceneAudioMetrics(scene, sceneProgress, activeWindow = 0.96) {
        let audioLevel = 0;
        let audioViseme = -1;
        let vocalAttack = 0;
        if (scene?.audioEnvelope && scene.audioEnvelope.length > 0 && sceneProgress < activeWindow) {
            const envIdx = Math.min(
                scene.audioEnvelope.length - 1,
                Math.floor((sceneProgress / activeWindow) * scene.audioEnvelope.length)
            );
            audioLevel = scene.audioEnvelope[envIdx] || 0;
            const prevLevel = envIdx > 0 ? (scene.audioEnvelope[envIdx - 1] || 0) : 0;
            vocalAttack = Math.max(0, audioLevel - prevLevel);
            if (scene.audioVisemes && envIdx < scene.audioVisemes.length) {
                audioViseme = scene.audioVisemes[envIdx];
            }
        }
        return { audioLevel, audioViseme, vocalAttack };
    }

    function drawLayeredParticles(ctx, particleFx, t, audioLevel, sceneIdx) {
        if (!particleFx || particleFx === 'none') return;
        ctx.save();
        if (particleFx === 'rain') {
            ctx.strokeStyle = 'rgba(186, 230, 253, 0.36)';
            ctx.lineWidth = 2;
            for (let i = 0; i < 18; i++) {
                const rx = (i * 37 + Math.floor(t * 140)) % CANVAS_W;
                const ry = (i * 79 + Math.floor(t * 420)) % CANVAS_H;
                ctx.beginPath();
                ctx.moveTo(rx, ry);
                ctx.lineTo(rx - 8, ry + 26);
                ctx.stroke();
            }
        } else if (particleFx === 'bubbles' || particleFx === 'embers') {
            const isBub = particleFx === 'bubbles';
            for (let i = 0; i < 12; i++) {
                const bx = 42 + ((i * 53 + Math.sin(t * 2 + i) * 18) % (CANVAS_W - 84));
                const by = CANVAS_H - ((t * (isBub ? 85 : 115) + i * 95) % (CANVAS_H + 60));
                const r = (isBub ? 6 : 3.5) + (i % 4) * 2.5 + audioLevel * 3;
                ctx.fillStyle = isBub ? 'rgba(186, 230, 253, 0.34)' : `rgba(251, 146, 60, ${0.45 + audioLevel * 0.3})`;
                ctx.beginPath();
                ctx.arc(bx, by, r, 0, Math.PI * 2);
                ctx.fill();
            }
        } else if (particleFx === 'petals' || particleFx === 'confetti') {
            const cols = particleFx === 'petals' ? ['#fda4af', '#fecdd3', '#fbcfe8'] : ['#facc15', '#38bdf8', '#4ade80', '#f43f5e'];
            for (let i = 0; i < 14; i++) {
                const x = (i * 44 + Math.sin(t * 2.4 + i) * 28) % CANVAS_W;
                const y = (t * 95 + i * 74) % CANVAS_H;
                ctx.save();
                ctx.translate(x, y);
                ctx.rotate(t * 2.6 + i);
                ctx.fillStyle = cols[i % cols.length];
                ctx.globalAlpha = 0.72;
                ctx.fillRect(-6, -3, 12, 6);
                ctx.restore();
            }
        } else if (particleFx === 'code') {
            ctx.fillStyle = `rgba(56, 189, 248, ${0.28 + audioLevel * 0.25})`;
            ctx.font = '700 14px monospace';
            const glyphs = ['01', '{}', '=>', '</>', '[]'];
            for (let i = 0; i < 10; i++) {
                const gx = 36 + (i * 51) % (CANVAS_W - 72);
                const gy = CANVAS_H - ((t * 72 + i * 110) % CANVAS_H);
                ctx.fillText(glyphs[(i + sceneIdx) % glyphs.length], gx, gy);
            }
        } else {
            // sparkles / stars
            for (let i = 0; i < 12; i++) {
                const sx = 34 + ((i * 47 + sceneIdx * 19) % (CANVAS_W - 68));
                const sy = 90 + ((i * 73) % (CANVAS_H - 220));
                const tw = 0.35 + Math.abs(Math.sin(t * 3.2 + i * 1.3)) * 0.65;
                ctx.fillStyle = `rgba(254, 240, 138, ${tw * (0.55 + audioLevel * 0.45)})`;
                ctx.beginPath();
                ctx.arc(sx, sy, 2.5 + tw * 3.2, 0, Math.PI * 2);
                ctx.fill();
            }
        }
        ctx.restore();
    }

    function computeLayeredTransform(motionType, p, t, audioLevel, pivot, isStage2 = false) {
        const easeOut = (v) => 1 - Math.pow(1 - Math.max(0, Math.min(1, v)), 3);
        const popIn = isStage2
            ? easeOut(Math.max(0, Math.min(1, (p - pivot) / 0.16)))
            : easeOut(Math.max(0, Math.min(1, p / 0.16)));

        let dx = 0;
        let dy = 0;
        let scale = popIn * (1 + audioLevel * 0.055);
        let rot = 0;
        let alpha = Math.max(0, Math.min(1, popIn * 1.15));

        if (!isStage2) {
            if (motionType === 'bounce') {
                dy = -Math.abs(Math.sin(t * 4.2)) * (12 + audioLevel * 18);
            } else if (motionType === 'slide-in') {
                dx = (1 - easeOut(Math.min(1, p / 0.24))) * -160;
            } else if (motionType === 'zoom-pop') {
                scale *= 0.92 + easeOut(Math.min(1, p * 1.4)) * 0.14;
            } else if (motionType === 'tilt-swing') {
                rot = Math.sin(t * 2.8) * 0.09;
            } else if (motionType === 'shake') {
                dx = Math.sin(t * 26) * (3 + audioLevel * 7);
            } else if (motionType === 'rocket-rise') {
                dy = (1 - easeOut(Math.min(1, p / 0.45))) * 95 - p * 28;
            } else {
                // float
                dy = Math.sin(t * 2.5) * 9;
                rot = Math.sin(t * 1.7) * 0.025;
            }
        } else {
            const sp = Math.max(0, p - pivot);
            if (motionType === 'fly-in-right') {
                dx = (1 - popIn) * 180;
            } else if (motionType === 'drop-slam') {
                dy = (1 - popIn) * -170;
            } else if (motionType === 'orbit') {
                dx = Math.cos(sp * 5) * 24;
                dy = Math.sin(sp * 5) * 16;
            } else if (motionType === 'slide-up') {
                dy = (1 - popIn) * 130;
            } else {
                // pop-burst
                scale *= 0.85 + Math.sin(Math.min(1, sp * 5) * Math.PI) * 0.22;
            }
        }
        return { dx, dy, scale, rot, alpha };
    }

    function drawAiLayeredScene(scene, sceneProgress, activeIdx, elapsed, prevScene, audioLevel, audioViseme, vocalAttack = 0) {
        const layer = scene.layeredAiScene || scene.layered2d;
        if (!layer) return;
        const pivot = Number.isFinite(scene.speechPivot) ? scene.speechPivot : 0.52;
        const afterPivot = sceneProgress >= pivot;
        const compMode = layer.compositionMode || ['center-stage', 'split-diagonal', 'closeup-low', 'top-down-orbit', 'comic-panel', 'minimal-panoramic'][activeIdx % 6];
        const syllablePunch = vocalAttack > 0.14 ? Math.min(0.16, vocalAttack * 0.45) : 0;

        // 1. Background World (540x960 bespoke AI environment) with varied camera motion & 4 distinct transitions
        const camMode = compMode === 'minimal-panoramic' ? 'panRight' : (layer.cameraMove || 'zoomIn');
        if (layer.bgImg) {
            drawImageWithMotion(layer.bgImg, sceneProgress, camMode === 'sway' ? 'zoomIn' : camMode, 1);
        } else {
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
        }

        if (activeIdx > 0 && prevScene && sceneProgress < 0.14) {
            const pNorm = 1 - Math.pow(1 - Math.max(0, Math.min(1, sceneProgress / 0.14)), 3);
            const prevLayered = prevScene.layeredAiScene || prevScene.layered2d;
            if (prevLayered?.bgImg) {
                if (activeIdx % 3 === 1) {
                    drawImageWithMotion(prevLayered.bgImg, 1, 'zoomIn', 1 - pNorm);
                } else if (activeIdx % 3 === 2) {
                    ctx.save();
                    ctx.globalAlpha = 1 - pNorm;
                    ctx.translate(-CANVAS_W * pNorm, 0);
                    drawImageWithMotion(prevLayered.bgImg, 1, 'zoomIn', 1);
                    ctx.restore();
                }
            }
        }

        // 2. Topic-matched atmospheric particles + soft hero spotlight + audio pulse accents
        drawLayeredParticles(ctx, layer.particleFx, elapsed, audioLevel, activeIdx);
        if (App.motionGraphics?.drawAudioPulseAccents) {
            App.motionGraphics.drawAudioPulseAccents(ctx, scene.artTheme || 'comic-pop', sceneProgress, elapsed, audioLevel, activeIdx);
        }

        // Spatial composition geometry scaled proportionally for 9:16 / 4:5 / 1:1 / 16:9
        const cx = CANVAS_W / 2;
        const cy = CANVAS_H * 0.43;
        const fitScale = Math.min(CANVAS_W / 540, CANVAS_H / 960);
        let hx = cx;
        let hy = cy;
        let hScale = (1.0 + syllablePunch) * fitScale;
        let hRotOffset = 0;
        let sx = cx + 86 * fitScale;
        let sy = cy - 60 * fitScale;
        let sScale = (1.0 + syllablePunch) * fitScale;

        if (compMode === 'split-diagonal') {
            ctx.save();
            ctx.strokeStyle = layer.isDarkBg ? 'rgba(250, 204, 21, 0.55)' : 'rgba(15, 23, 42, 0.25)';
            ctx.lineWidth = 4;
            ctx.setLineDash([12, 10]);
            ctx.beginPath();
            ctx.moveTo(40, CANVAS_H * 0.65);
            ctx.lineTo(CANVAS_W - 40, CANVAS_H * 0.24);
            ctx.stroke();
            ctx.restore();
            hx = afterPivot && layer.stage2Img ? cx - 110 * fitScale : cx - 60 * fitScale;
            hy = cy - 60 * fitScale;
            hScale = ((afterPivot && layer.stage2Img ? 0.82 : 0.96) + syllablePunch) * fitScale;
            hRotOffset = -0.06;
            sx = cx + 110 * fitScale;
            sy = cy + 95 * fitScale;
            sScale = (0.94 + syllablePunch) * fitScale;
        } else if (compMode === 'closeup-low') {
            hx = cx;
            hy = cy + 85 * fitScale;
            hScale = (1.22 + syllablePunch) * fitScale;
            sx = cx;
            sy = cy - 160 * fitScale;
            sScale = (0.88 + syllablePunch) * fitScale;
        } else if (compMode === 'top-down-orbit') {
            hx = afterPivot && layer.stage2Img ? cx - 98 * fitScale : cx;
            hy = afterPivot && layer.stage2Img ? cy - 105 * fitScale : cy;
            hScale = ((afterPivot && layer.stage2Img ? 0.78 : 1.02) + syllablePunch) * fitScale;
            sx = cx + 92 * fitScale;
            sy = cy + 105 * fitScale;
            sScale = (1.05 + syllablePunch) * fitScale;
        } else if (compMode === 'comic-panel') {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(-0.035);
            ctx.fillStyle = layer.isDarkBg ? 'rgba(15, 23, 42, 0.58)' : 'rgba(255, 255, 255, 0.62)';
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 4;
            ctx.beginPath();
            const pw = Math.min(416, CANVAS_W - 80) * fitScale;
            const ph = Math.min(420, CANVAS_H - 140) * fitScale;
            ctx.roundRect(-pw / 2, -ph / 2, pw, ph, 26);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
            hx = afterPivot && layer.stage2Img ? cx - 80 * fitScale : cx;
            hy = cy;
            hScale = (0.92 + syllablePunch) * fitScale;
            sx = cx + 115 * fitScale;
            sy = cy - 75 * fitScale;
        } else if (compMode === 'minimal-panoramic') {
            const glideX = -90 + sceneProgress * 180;
            hx = cx + glideX * 0.45 * fitScale;
            hy = cy + 25 * fitScale;
            hScale = (0.80 + syllablePunch) * fitScale;
            sx = cx - glideX * 0.35 * fitScale;
            sy = cy - 120 * fitScale;
            sScale = (0.78 + syllablePunch) * fitScale;
        } else {
            hx = afterPivot && layer.stage2Img ? cx - 72 * fitScale : cx;
            hy = cy;
            sx = cx + 95 * fitScale;
            sy = cy - 60 * fitScale;
        }

        // Soft volumetric spotlight behind active hero coordinates for 2.5D depth
        ctx.save();
        const spotGrad = ctx.createRadialGradient(hx, hy, 24 * fitScale, hx, hy, 220 * fitScale);
        spotGrad.addColorStop(0, layer.isDarkBg ? `rgba(56, 189, 248, ${0.22 + audioLevel * 0.16})` : `rgba(255, 255, 255, ${0.32 + audioLevel * 0.14})`);
        spotGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = spotGrad;
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
        ctx.restore();

        // 3. Foreground Hero Layer (moves smoothly + breathes & punches on stressed vocal syllables!)
        if (layer.heroImg) {
            const tr = computeLayeredTransform(layer.heroMotion, sceneProgress, elapsed, audioLevel, pivot, false);
            if (tr.alpha > 0.02) {
                ctx.save();
                ctx.globalAlpha = tr.alpha;
                ctx.translate(hx + tr.dx, hy + tr.dy);
                ctx.rotate(tr.rot + hRotOffset);
                ctx.scale(tr.scale * hScale, tr.scale * hScale);
                ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
                ctx.beginPath();
                ctx.ellipse(0, 152, 110, 18, 0, 0, Math.PI * 2);
                ctx.fill();
                ctx.drawImage(layer.heroImg, -184, -184, 368, 368);
                ctx.restore();
            }
        }

        // 4. Phase-2 Reaction / Payoff Layer + Pivot Shockwave Ring Burst!
        if (afterPivot && sceneProgress < pivot + 0.15) {
            const ringP = (sceneProgress - pivot) / 0.15;
            ctx.save();
            ctx.strokeStyle = layer.isDarkBg ? `rgba(56, 189, 248, ${(1 - ringP) * 0.68})` : `rgba(245, 158, 11, ${(1 - ringP) * 0.68})`;
            ctx.lineWidth = 7 * (1 - ringP);
            ctx.beginPath();
            ctx.arc(sx, sy, 35 + ringP * 195, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }
        if (layer.stage2Img && afterPivot) {
            const tr2 = computeLayeredTransform(layer.stage2Motion, sceneProgress, elapsed, audioLevel, pivot, true);
            if (tr2.alpha > 0.02) {
                ctx.save();
                ctx.globalAlpha = tr2.alpha;
                ctx.translate(sx + tr2.dx, sy + tr2.dy);
                ctx.rotate(tr2.rot);
                ctx.scale(tr2.scale * sScale, tr2.scale * sScale);
                ctx.drawImage(layer.stage2Img, -158, -158, 316, 316);
                ctx.restore();
            }
        }

        // 5. Audio-Driven Kinetic Visualizer (adapts cleanly to stage width/height)
        ctx.save();
        if (activeIdx % 2 === 0) {
            const ringR = (164 + audioLevel * 28 + syllablePunch * 40) * fitScale;
            ctx.strokeStyle = layer.isDarkBg ? `rgba(56, 189, 248, ${0.18 + audioLevel * 0.35})` : `rgba(249, 115, 22, ${0.14 + audioLevel * 0.32})`;
            ctx.lineWidth = 3 + audioLevel * 3;
            ctx.beginPath();
            ctx.arc(hx, hy, ringR, 0, Math.PI * 2);
            ctx.stroke();
        } else {
            const barCount = 14;
            const startX = cx - ((barCount - 1) * 14) / 2;
            for (let b = 0; b < barCount; b++) {
                const amp = 4 + Math.abs(Math.sin(elapsed * 9 + b * 0.7)) * (8 + audioLevel * 24);
                ctx.fillStyle = layer.isDarkBg ? 'rgba(56, 189, 248, 0.72)' : 'rgba(15, 23, 42, 0.52)';
                ctx.beginPath();
                ctx.roundRect(startX + b * 14 - 3, CANVAS_H - 38 - amp, 6, amp, 3);
                ctx.fill();
            }
        }
        ctx.restore();

        // 6. Optional emphasis tag & selective host cameo ONLY when scene requests it (no forced clone per scene!)
        if (layer.emphasisWords && App.motionGraphics?.drawShortPillBadge) {
            App.motionGraphics.drawShortPillBadge(ctx, layer.emphasisWords, cx, Math.max(76, CANVAS_H * 0.13), '#0f172a', '#fde047', 1, scene.artTheme || 'comic-pop');
        }
        if (layer.showHost && scene.motionCue?.cast && App.motionGraphics?.drawNarratorCameo) {
            App.motionGraphics.drawNarratorCameo(ctx, CANVAS_W - 72, CANVAS_H - 94, elapsed, scene.motionCue.characterMood || 'happy', audioLevel, scene.motionCue.cast, audioViseme, scene.artTheme || 'comic-pop');
        }
    }

    function renderFrameAtTime(elapsed) {
        if (!ctx || studioScenes.length === 0) return;

        if (typeof ctx.setTransform === 'function') {
            ctx.setTransform(exportRenderScale, 0, 0, exportRenderScale, 0, 0);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
        }

        let acc = 0;
        let activeIdx = 0;
        let sceneProgress = 0;

        for (let i = 0; i < studioScenes.length; i++) {
            const dur = studioScenes[i].duration;
            if (elapsed >= acc && elapsed < acc + dur) {
                activeIdx = i;
                sceneProgress = (elapsed - acc) / dur;
                break;
            }
            acc += dur;
            if (i === studioScenes.length - 1) {
                activeIdx = i;
                sceneProgress = 1;
            }
        }

        const currentScene = studioScenes[activeIdx];
        const is3dCinema = currentScene.visualStyle === '3d-cinema' && Boolean(App.stage3d?.getStatus?.().ready);
        const isLayeredAi2d = !is3dCinema && currentScene.visualStyle === 'ai-layered-2d' && Boolean(currentScene.layeredAiScene || currentScene.layered2d);
        const isSvgVisual = !is3dCinema && currentScene.visualStyle === 'ai-svg' && Boolean(currentScene.imageObj);
        const isCartoonAiVisual = !is3dCinema && currentScene.visualStyle === 'ai-cartoon' && Boolean(currentScene.imageObj);
        const isPhotoVisual =
            !is3dCinema &&
            (currentScene.visualStyle === 'real-cinema' ||
                currentScene.visualStyle === 'photo' ||
                currentScene.visualStyle === 'ai-image' ||
                currentScene.visualStyle === 'google-flow') &&
            Boolean(currentScene.videoEl || currentScene.imageObj);
        const isMotionStyle = !is3dCinema && !isLayeredAi2d && !isSvgVisual && !isPhotoVisual && !isCartoonAiVisual && Boolean(App.motionGraphics);
        ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

        if (currentScene.videoEl) {
            syncVideoToSceneProgress(currentScene.videoEl, sceneProgress, currentScene.duration);
        } else if (isPlaying && !isRecording) {
            pauseAllSceneVideos(null);
        }

        const drawMotionInActiveRatio = (scene, scProg, idx, elap, prevSc, aLvl, aVis) => {
            const layoutId = scene?.motionCue?.layout || '';
            if (App.motionGraphics?.hasResponsiveLayout?.(layoutId)) {
                App.motionGraphics.drawMotionScene(ctx, scene, scProg, idx, elap, prevSc, aLvl, aVis, {
                    width: CANVAS_W,
                    height: CANVAS_H
                });
                return;
            }
            if (CANVAS_W === 540 && CANVAS_H === 960) {
                App.motionGraphics.drawMotionScene(ctx, scene, scProg, idx, elap, prevSc, aLvl, aVis);
                return;
            }
            // Fill non-9:16 viewports with the scene's own art-directed palette/backdrop instead of static gray bars
            if (App.motionGraphics?.drawViewportBackdrop) {
                App.motionGraphics.drawViewportBackdrop(ctx, scene, idx, elap, CANVAS_W, CANVAS_H);
            } else {
                const bgGrad = ctx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
                bgGrad.addColorStop(0, '#1c1917');
                bgGrad.addColorStop(0.5, '#292524');
                bgGrad.addColorStop(1, '#12100e');
                ctx.fillStyle = bgGrad;
                ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
            }

            const fitScale = Math.min(CANVAS_W / 540, CANVAS_H / 960);
            const drawW = 540 * fitScale;
            const drawH = 960 * fitScale;
            const ox = (CANVAS_W - drawW) / 2;
            const oy = (CANVAS_H - drawH) / 2;
            ctx.save();
            ctx.translate(ox, oy);
            ctx.scale(fitScale, fitScale);
            App.motionGraphics.drawMotionScene(ctx, scene, scProg, idx, elap, prevSc, aLvl, aVis);
            ctx.restore();
        };

        if (is3dCinema) {
            const { audioLevel, audioViseme } = sampleSceneAudioMetrics(currentScene, sceneProgress, 0.96);
            const drawn3d = App.stage3d.renderSceneFrame(ctx, currentScene, sceneProgress, activeIdx, elapsed, audioLevel, audioViseme);
            if (!drawn3d && App.motionGraphics) {
                const prevScene = activeIdx > 0 ? studioScenes[activeIdx - 1] : null;
                drawMotionInActiveRatio(currentScene, sceneProgress, activeIdx, elapsed, prevScene, audioLevel, audioViseme);
            }
        } else if (isLayeredAi2d) {
            const prevScene = activeIdx > 0 ? studioScenes[activeIdx - 1] : null;
            const { audioLevel, audioViseme, vocalAttack } = sampleSceneAudioMetrics(currentScene, sceneProgress, 0.96);
            drawAiLayeredScene(currentScene, sceneProgress, activeIdx, elapsed, prevScene, audioLevel, audioViseme, vocalAttack);
        } else if (isMotionStyle) {
            // 1. Composable 2D Motion Infographic Scene driven by 30Hz real speech envelope + visemes
            const prevScene = activeIdx > 0 ? studioScenes[activeIdx - 1] : null;
            const { audioLevel, audioViseme } = sampleSceneAudioMetrics(currentScene, sceneProgress, 0.96);
            drawMotionInActiveRatio(currentScene, sceneProgress, activeIdx, elapsed, prevScene, audioLevel, audioViseme);
        } else {
            // 1. Real Photo/Video Cinema OR Custom AI Cartoon/SVG + Varied Creative Transitions
            const transitionKind = isCartoonAiVisual || isSvgVisual || currentScene.visualStyle === 'real-cinema'
                ? ['whip-slide', 'diagonal-wipe', 'iris-circle', 'crossfade'][activeIdx % 4]
                : 'crossfade';
            const prevVisualMedia = studioScenes[activeIdx - 1]?.videoEl || studioScenes[activeIdx - 1]?.imageObj;
            const curVisualMedia = currentScene.videoEl || currentScene.imageObj;
            const useWipe =
                (isCartoonAiVisual || isSvgVisual || currentScene.visualStyle === 'real-cinema') &&
                activeIdx > 0 &&
                Boolean(prevVisualMedia) &&
                Boolean(curVisualMedia) &&
                sceneProgress < 0.14 &&
                (transitionKind === 'diagonal-wipe' || transitionKind === 'iris-circle' || transitionKind === 'whip-slide');

            if (useWipe && transitionKind === 'iris-circle') {
                const irisP = 1 - Math.pow(1 - Math.max(0, Math.min(1, sceneProgress / 0.14)), 3);
                const prevSc = studioScenes[activeIdx - 1];
                drawMediaElementWithMotion(prevVisualMedia, 1, prevSc.motionType, 1, prevSc.imageObj);
                ctx.save();
                ctx.beginPath();
                ctx.arc(CANVAS_W / 2, CANVAS_H / 2, 30 + irisP * 760, 0, Math.PI * 2);
                ctx.clip();
                drawMediaElementWithMotion(curVisualMedia, sceneProgress, currentScene.motionType, 1, currentScene.imageObj);
                ctx.restore();
            } else if (useWipe && transitionKind === 'whip-slide') {
                const whipP = 1 - Math.pow(1 - Math.max(0, Math.min(1, sceneProgress / 0.14)), 3);
                const prevSc = studioScenes[activeIdx - 1];
                ctx.save();
                ctx.translate(-CANVAS_W * whipP, 0);
                drawMediaElementWithMotion(prevVisualMedia, 1, prevSc.motionType, 1, prevSc.imageObj);
                ctx.restore();
                ctx.save();
                ctx.translate(CANVAS_W * (1 - whipP), 0);
                drawMediaElementWithMotion(curVisualMedia, sceneProgress, currentScene.motionType, 1, currentScene.imageObj);
                ctx.restore();
            } else if (useWipe) {
                const wipeP = Math.max(0, Math.min(1, sceneProgress / 0.14));
                const easeP = 1 - Math.pow(1 - wipeP, 3);
                const prevSc = studioScenes[activeIdx - 1];
                drawMediaElementWithMotion(prevVisualMedia, 1, prevSc.motionType, 1, prevSc.imageObj);
                const sweepX = -260 + (CANVAS_W + 500) * easeP;
                ctx.save();
                ctx.fillStyle = '#0ea5e9';
                ctx.beginPath();
                ctx.moveTo(sweepX - 180, 0);
                ctx.lineTo(sweepX + 40, 0);
                ctx.lineTo(sweepX - 100, CANVAS_H);
                ctx.lineTo(sweepX - 320, CANVAS_H);
                ctx.closePath();
                ctx.fill();

                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(sweepX - 140, 0);
                ctx.lineTo(sweepX - 280, CANVAS_H);
                ctx.lineTo(0, CANVAS_H);
                ctx.closePath();
                ctx.clip();
                drawMediaElementWithMotion(curVisualMedia, sceneProgress, currentScene.motionType, 1, currentScene.imageObj);
                ctx.restore();
            } else if (curVisualMedia) {
                drawMediaElementWithMotion(curVisualMedia, sceneProgress, currentScene.motionType, 1, currentScene.imageObj);
                if (sceneProgress < 0.14 && activeIdx > 0 && prevVisualMedia) {
                    const fadeOutAlpha = 1 - sceneProgress / 0.14;
                    drawMediaElementWithMotion(
                        prevVisualMedia,
                        1,
                        studioScenes[activeIdx - 1].motionType,
                        fadeOutAlpha,
                        studioScenes[activeIdx - 1].imageObj
                    );
                }
            } else {
                if (!cachedFallbackGrad) {
                    cachedFallbackGrad = ctx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
                    cachedFallbackGrad.addColorStop(0, '#1e1b4b');
                    cachedFallbackGrad.addColorStop(1, '#090d16');
                }
                ctx.fillStyle = cachedFallbackGrad;
                ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
            }

            // 1b. In AI Cartoon & AI SVG 2D modes, overlay audio-reactive motion sparks, varied tags & 30Hz lip cameo
            if ((isCartoonAiVisual || isSvgVisual) && App.motionGraphics) {
                const { audioLevel, audioViseme } = sampleSceneAudioMetrics(currentScene, sceneProgress, 0.94);
                const cue = currentScene.motionCue || {};
                const sceneTheme = currentScene.artTheme || 'comic-pop';
                if (typeof App.motionGraphics.drawAudioPulseAccents === 'function') {
                    App.motionGraphics.drawAudioPulseAccents(ctx, sceneTheme, sceneProgress, elapsed, audioLevel, activeIdx);
                }
                if (cue.focusTag && App.motionGraphics.drawShortPillBadge) {
                    App.motionGraphics.drawShortPillBadge(ctx, cue.focusTag, CANVAS_W - 116, 64, '#2563eb', '#ffffff', 1, sceneTheme);
                }
                if (cue.cast && App.motionGraphics.drawNarratorCameo) {
                    App.motionGraphics.drawNarratorCameo(ctx, CANVAS_W - 74, CANVAS_H - 92, elapsed, cue.characterMood || 'happy', audioLevel, cue.cast, audioViseme, sceneTheme);
                }
            }

            // 2. Subtle gradient overlay + voice-synced audio wave bars for Real Cinema / Photo / AI Photo
            if (!isSvgVisual && !isCartoonAiVisual) {
                if (!cachedOverlayGrad) {
                    cachedOverlayGrad = ctx.createLinearGradient(0, 0, 0, CANVAS_H);
                    cachedOverlayGrad.addColorStop(0, 'rgba(0,0,0,0.45)');
                    cachedOverlayGrad.addColorStop(0.2, 'rgba(0,0,0,0.0)');
                    cachedOverlayGrad.addColorStop(0.62, 'rgba(0,0,0,0.05)');
                    cachedOverlayGrad.addColorStop(1, 'rgba(0,0,0,0.78)');
                }
                ctx.fillStyle = cachedOverlayGrad;
                ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

                if (currentScene.visualStyle === 'real-cinema') {
                    const { audioLevel } = sampleSceneAudioMetrics(currentScene, sceneProgress, 0.96);
                    if (currentScene.motionCue?.focusTag && App.motionGraphics?.drawShortPillBadge) {
                        App.motionGraphics.drawShortPillBadge(ctx, currentScene.motionCue.focusTag, CANVAS_W / 2, 86, 'rgba(15, 23, 42, 0.78)', '#fde047', 1);
                    }
                    ctx.save();
                    const barCount = 14;
                    const startX = CANVAS_W / 2 - ((barCount - 1) * 14) / 2;
                    for (let b = 0; b < barCount; b++) {
                        const amp = 4 + Math.abs(Math.sin(elapsed * 9 + b * 0.7)) * (8 + audioLevel * 22);
                        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
                        ctx.beginPath();
                        ctx.roundRect(startX + b * 14 - 3, CANVAS_H - 44 - amp, 6, amp, 3);
                        ctx.fill();
                    }
                    ctx.restore();
                }
            }
        }

        // 3. Top Story Progress Bars (adapts cleanly for dark backdrops & photo mode)
        const count = studioScenes.length;
        const barGap = count > 8 ? 4 : 6;
        const barWidth = (CANVAS_W - 48 - (count - 1) * barGap) / count;
        const bdName = currentScene.motionCue?.backdrop;
        const useLightBar =
            (is3dCinema && !['nature-sunrise', 'cozy-studio'].includes(currentScene.world3dKey)) ||
            isPhotoVisual ||
            isCartoonAiVisual ||
            (isLayeredAi2d && Boolean(currentScene.layeredAiScene?.isDarkBg)) ||
            (isMotionStyle &&
                (bdName === 'night-calm' ||
                    bdName === 'bedroom-night' ||
                    bdName === 'server-tech' ||
                    bdName === 'blueprint-dark' ||
                    bdName === 'work-late' ||
                    bdName === 'bank-vault' ||
                    bdName === 'street-rain' ||
                    bdName === 'warning-stage'));
        const isCleanSubtitle = is3dCinema || isLayeredAi2d || isMotionStyle || isSvgVisual || isCartoonAiVisual;
        for (let i = 0; i < count; i++) {
            const bx = 24 + i * (barWidth + barGap);
            ctx.fillStyle = useLightBar ? 'rgba(255,255,255,0.32)' : 'rgba(15,23,42,0.18)';
            ctx.beginPath();
            ctx.roundRect(bx, 18, barWidth, 5, 3);
            ctx.fill();

            if (i < activeIdx) {
                ctx.fillStyle = useLightBar ? '#ffffff' : '#0f172a';
                ctx.beginPath();
                ctx.roundRect(bx, 18, barWidth, 5, 3);
                ctx.fill();
            } else if (i === activeIdx) {
                ctx.fillStyle = useLightBar ? '#ffffff' : '#0f172a';
                ctx.beginPath();
                ctx.roundRect(bx, 18, barWidth * Math.min(1, sceneProgress), 5, 3);
                ctx.fill();
            }
        }

        // 3b & 3c & 4. Render optional text/subtitles ONLY when explicitly enabled
        const showSubtitles = Boolean(currentScene.showSubtitles);
        if (showSubtitles) {
            const centerX = CANVAS_W / 2;
            const subStyle = currentScene.subtitleStyle || activeSubtitleStyle || 'brand-yellow';
            const brandProf = App.brandKit?.getActiveProfile?.();
            const brandHighlightHex = brandProf?.palette?.primary || '#fde047';

            // Dynamic Beat Callout Pill in Photo mode
            if (!isCleanSubtitle && currentScene.motionCue && (activeIdx > 0 || precomputedTitleLines.length === 0)) {
                const badgeText =
                    currentScene.motionCue.accentBadge ||
                    currentScene.motionCue.topBadge ||
                    (currentScene.motionCue.items && currentScene.motionCue.items[0]);
                if (badgeText) {
                    const badgeAlpha = sceneProgress < 0.15 ? sceneProgress / 0.15 : 1;
                    ctx.save();
                    ctx.globalAlpha = badgeAlpha;
                    ctx.font = '800 17px Inter, sans-serif';
                    const tw = ctx.measureText(badgeText).width;
                    const pw = Math.min(CANVAS_W - 80, Math.max(100, tw + 34));
                    ctx.fillStyle = brandHighlightHex;
                    ctx.beginPath();
                    ctx.roundRect(centerX - pw / 2, 42, pw, 34, 17);
                    ctx.fill();
                    ctx.fillStyle = '#0f172a';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(badgeText, centerX, 60, pw - 16);
                    ctx.restore();
                }
            }

            // Top Hook Title Banner during first beat in Photo mode
            if (!isCleanSubtitle && activeIdx === 0 && precomputedTitleLines.length > 0) {
                const boxH = precomputedTitleLines.length * 28 + 22;
                const fadeOut = sceneProgress > 0.85 ? Math.max(0, 1 - (sceneProgress - 0.85) / 0.15) : 1;
                ctx.save();
                ctx.globalAlpha = fadeOut;
                ctx.fillStyle = brandHighlightHex;
                ctx.beginPath();
                ctx.roundRect(38, 46, CANVAS_W - 76, boxH, 16);
                ctx.fill();

                ctx.fillStyle = '#0f172a';
                ctx.font = '900 21px Inter, sans-serif';
                ctx.textAlign = 'center';
                precomputedTitleLines.forEach((line, idx) => {
                    ctx.fillText(line, centerX, 74 + idx * 28);
                });
                ctx.restore();
            }

            // Precomputed dynamic subtitles weighted by exact WordBoundary timings (or spoken word length fallback)
            const chunks = currentScene.precomputedChunks;
            if (chunks && chunks.length > 0) {
                const exactMode = Boolean(chunks[0]?.isExactTiming);
                const speechNorm = exactMode
                    ? Math.min(0.9999, Math.max(0, sceneProgress))
                    : Math.min(0.9999, Math.max(0, sceneProgress / 0.94));
                let chunkIdx = chunks.findIndex((c) => typeof c.endRatio === 'number' && speechNorm < c.endRatio);
                if (chunkIdx < 0) {
                    chunkIdx = typeof chunks[0].endRatio === 'number'
                        ? chunks.length - 1
                        : Math.min(chunks.length - 1, Math.floor(speechNorm * chunks.length));
                }
                const chunk = chunks[chunkIdx];
                const cStart = typeof chunk.startRatio === 'number' ? chunk.startRatio : chunkIdx / chunks.length;
                const cEnd = typeof chunk.endRatio === 'number' ? chunk.endRatio : (chunkIdx + 1) / chunks.length;
                const chunkLocalProgress = Math.max(0, Math.min(1, (speechNorm - cStart) / Math.max(0.01, cEnd - cStart)));
                const popScale = chunkLocalProgress < 0.16 ? 0.9 + (chunkLocalProgress / 0.16) * 0.1 : 1.0;

                ctx.font = `900 ${chunk.fontSize}px Inter, sans-serif`;
                ctx.save();
                ctx.translate(centerX, chunk.startY);
                ctx.scale(popScale, popScale);
                ctx.translate(-centerX, -chunk.startY);

                if (subStyle === 'brand-yellow') {
                    const boxTop = chunk.startY - chunk.fontSize - 8;
                    const boxHeight = chunk.lines.length * chunk.lineHeight + 16;
                    ctx.fillStyle = 'rgba(28, 25, 23, 0.78)';
                    ctx.strokeStyle = brandHighlightHex;
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.roundRect(36, boxTop, CANVAS_W - 72, boxHeight, 16);
                    ctx.fill();
                    ctx.stroke();
                } else if (!isCleanSubtitle && subStyle !== 'minimal') {
                    const boxTop = chunk.startY - chunk.fontSize - 4;
                    const boxHeight = chunk.lines.length * chunk.lineHeight + 12;
                    ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
                    ctx.beginPath();
                    ctx.roundRect(28, boxTop, CANVAS_W - 56, boxHeight, 16);
                    ctx.fill();
                }

                ctx.textAlign = 'center';
                ctx.lineJoin = 'round';
                ctx.strokeStyle = isCleanSubtitle || subStyle === 'brand-yellow' ? '#1c1917' : 'rgba(0, 0, 0, 0.95)';
                ctx.lineWidth = subStyle === 'brand-yellow' ? 8 : isCleanSubtitle ? 8 : 7;

                // Kinetic word-group highlight within chunk (using exact WordBoundary ratios when present)
                let globalLineWordOffset = 0;
                const chunkTotalWords = chunk.lines.reduce((acc, ln) => acc + ln.split(/\s+/).filter(Boolean).length, 0);
                let exactActiveFlatIdx = -1;
                if (exactMode && Array.isArray(chunk.wordRatios) && chunk.wordRatios.length > 0) {
                    exactActiveFlatIdx = chunk.wordRatios.findIndex((wr) => speechNorm >= wr.startRatio && speechNorm <= wr.endRatio);
                    if (exactActiveFlatIdx < 0) {
                        const upcoming = chunk.wordRatios.findIndex((wr) => speechNorm < wr.startRatio);
                        exactActiveFlatIdx = upcoming >= 0 ? Math.max(0, upcoming - 1) : chunk.wordRatios.length - 1;
                    }
                }
                const fallbackFlatActiveIdx = Math.min(Math.max(0, chunkTotalWords - 1), Math.floor(chunkLocalProgress * Math.max(1, chunkTotalWords)));
                const targetFlatWordIdx = exactActiveFlatIdx >= 0 ? exactActiveFlatIdx : fallbackFlatActiveIdx;

                chunk.lines.forEach((line, i) => {
                    const ly = chunk.startY + i * chunk.lineHeight;
                    if (subStyle === 'brand-yellow') {
                        const words = line.split(/\s+/).filter(Boolean);
                        const lineW = ctx.measureText(line).width;
                        let cursorX = centerX - lineW / 2;
                        ctx.textAlign = 'left';
                        words.forEach((w, wi) => {
                            const flatIdx = globalLineWordOffset + wi;
                            const piece = wi < words.length - 1 ? `${w} ` : w;
                            const pw = ctx.measureText(piece).width;
                            ctx.strokeText(piece, cursorX, ly);
                            ctx.fillStyle = flatIdx === targetFlatWordIdx ? brandHighlightHex : '#ffffff';
                            ctx.fillText(piece, cursorX, ly);
                            cursorX += pw;
                        });
                        globalLineWordOffset += words.length;
                        ctx.textAlign = 'center';
                    } else {
                        ctx.strokeText(line, centerX, ly);
                        if (isCleanSubtitle) {
                            ctx.fillStyle = '#ffffff';
                        } else {
                            const isHighlight = activeIdx === 0 || (activeIdx === 4 && i === 0);
                            ctx.fillStyle = isHighlight ? brandHighlightHex : '#ffffff';
                        }
                        ctx.fillText(line, centerX, ly);
                    }
                });
                ctx.restore();
            }
        }

        // 5. Optional Channel Brand Watermark Pill (subtle top-right safe zone when BrandKit overlay is enabled)
        const activeBrand = App.brandKit?.getActiveProfile?.();
        if (activeBrand?.showWatermark && activeBrand?.channelName) {
            ctx.save();
            ctx.font = '800 12px Inter, sans-serif';
            const badgeLabel = activeBrand.channelName;
            const tw = ctx.measureText(badgeLabel).width;
            const bw = Math.min(180, tw + 22);
            const bx = CANVAS_W - 24 - bw;
            const by = 32;
            ctx.fillStyle = 'rgba(12, 27, 33, 0.65)';
            ctx.strokeStyle = activeBrand.palette?.primary || '#FACC15';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, 24, 12);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = activeBrand.palette?.primary || '#FACC15';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(badgeLabel, bx + bw / 2, by + 12, bw - 12);
            ctx.restore();
        }

        updateTimerText(elapsed);
        if (callbacks.onProgressUpdate) {
            const nowMs = Date.now();
            if (!isPlaying || elapsed <= 0.05 || elapsed >= totalDuration - 0.05 || nowMs - lastProgressEmitMs >= 180) {
                lastProgressEmitMs = nowMs;
                callbacks.onProgressUpdate(elapsed, totalDuration);
            }
        }
    }

    function renderPostImageCard({
        headline = 'CHUYỆN GÌ CŨNG KỂ',
        subheadline = 'Cười một chút, đời dễ thở hơn!',
        bodyText = '',
        badgeText = 'CHUYỆN GÌ CŨNG KỂ',
        footerText = '',
        slideLabel = '',
        bgImageObj = null,
        ratioKey = activeAspectRatio,
        showMascot = true
    } = {}) {
        if (!canvasEl || !ctx) return false;
        const spec = setAspectRatio(ratioKey);
        const w = spec.w;
        const h = spec.h;
        const brand = App.brandKit?.getActiveProfile?.();
        const gold = brand?.palette?.primary || '#FACC15';
        const cream = brand?.palette?.cream || '#FDF6E9';
        const ink = '#1C1917';
        const darkBg = brand?.palette?.dark || '#1C1917';
        const accent = brand?.palette?.accent || '#EA580C';
        const resolvedFooter = footerText || (brand?.channelName ? `${brand.channelName} • ${brand.tagline || ''}`.replace(/\s*•\s*$/, '') : 'Creator Studio');
        const isCatBrand = !brand || brand.id === 'chuyen-gi-cung-ke';

        ctx.save();
        ctx.fillStyle = darkBg;
        ctx.fillRect(0, 0, w, h);

        if (bgImageObj) {
            drawMediaElementWithMotion(bgImageObj, 0.5, 'none', 1, bgImageObj);
            const scrim = ctx.createLinearGradient(0, 0, 0, h);
            scrim.addColorStop(0, 'rgba(15, 23, 42, 0.72)');
            scrim.addColorStop(0.45, bodyText ? 'rgba(15, 23, 42, 0.52)' : 'rgba(15, 23, 42, 0.22)');
            scrim.addColorStop(1, 'rgba(15, 23, 42, 0.90)');
            ctx.fillStyle = scrim;
            ctx.fillRect(0, 0, w, h);
        } else {
            const bgGrad = ctx.createLinearGradient(0, 0, w, h);
            bgGrad.addColorStop(0, darkBg);
            bgGrad.addColorStop(0.55, '#1C1917');
            bgGrad.addColorStop(1, '#292018');
            ctx.fillStyle = bgGrad;
            ctx.fillRect(0, 0, w, h);

            const glow = ctx.createRadialGradient(w * 0.5, h * 0.42, 20, w * 0.5, h * 0.42, Math.max(w, h) * 0.65);
            glow.addColorStop(0, 'rgba(250, 204, 21, 0.22)');
            glow.addColorStop(1, 'rgba(250, 204, 21, 0)');
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, w, h);
        }

        // Gold/brand outer frame border
        ctx.strokeStyle = gold;
        ctx.lineWidth = Math.max(5, Math.round(w * 0.014));
        ctx.strokeRect(12, 12, w - 24, h - 24);

        // Top badge pill (+ optional slide counter for Carousel)
        const padX = 28;
        ctx.font = '800 15px Inter, sans-serif';
        const pillText = String(badgeText || brand?.channelName || 'CREATOR STUDIO').toUpperCase();
        const pillW = Math.min(w - padX * 2 - (slideLabel ? 76 : 0), ctx.measureText(pillText).width + 36);
        const pillX = slideLabel ? padX : (w - pillW) / 2;
        const pillY = 30;
        ctx.fillStyle = gold;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, 34, 17);
        ctx.fill();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.fillStyle = ink;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText, pillX + pillW / 2, pillY + 17, pillW - 18);

        if (slideLabel) {
            ctx.font = '900 13px Inter, sans-serif';
            const sw = 62;
            const sx = w - padX - sw;
            ctx.fillStyle = 'rgba(28, 25, 23, 0.85)';
            ctx.strokeStyle = gold;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(sx, pillY, sw, 34, 17);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = gold;
            ctx.fillText(slideLabel, sx + sw / 2, pillY + 17);
        }

        // Center visual emblem when no background image is supplied and no long body card
        if (showMascot && isCatBrand && !bgImageObj && !bodyText) {
            const cx = w / 2;
            const cy = h * 0.43;
            const r = Math.min(w, h) * 0.16;
            ctx.save();
            ctx.translate(cx, cy);
            ctx.fillStyle = '#FB923C';
            ctx.strokeStyle = ink;
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.moveTo(-r * 0.72, -r * 0.25);
            ctx.lineTo(-r * 0.85, -r * 0.95);
            ctx.lineTo(-r * 0.22, -r * 0.65);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(r * 0.72, -r * 0.25);
            ctx.lineTo(r * 0.85, -r * 0.95);
            ctx.lineTo(r * 0.22, -r * 0.65);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = gold;
            ctx.beginPath();
            ctx.moveTo(-r * 0.35, -r * 0.78);
            ctx.lineTo(-r * 0.24, -r * 1.15);
            ctx.lineTo(0, -r * 0.92);
            ctx.lineTo(r * 0.24, -r * 1.15);
            ctx.lineTo(r * 0.35, -r * 0.78);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#FB923C';
            ctx.beginPath();
            ctx.ellipse(0, 0, r * 0.9, r * 0.76, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = ink;
            ctx.beginPath();
            ctx.roundRect(-r * 0.68, -r * 0.24, r * 0.58, r * 0.34, 8);
            ctx.roundRect(r * 0.1, -r * 0.24, r * 0.58, r * 0.34, 8);
            ctx.fill();
            ctx.fillRect(-r * 0.12, -r * 0.12, r * 0.24, 5);
            ctx.beginPath();
            ctx.arc(0, r * 0.22, r * 0.22, 0.15, Math.PI - 0.15);
            ctx.stroke();
            ctx.restore();
        }

        // Bold Headline + Subheadline + Optional Carousel Body Card
        const maxTextW = w - 64;
        const headSize = bodyText ? (h <= 560 ? 25 : 30) : (h <= 560 ? 28 : 34);
        ctx.font = `900 ${headSize}px Inter, sans-serif`;
        const headLines = measureWrappedLines(ctx, String(headline || '').toUpperCase(), maxTextW).slice(0, 3);
        const subFontSize = 18;
        ctx.font = `700 ${subFontSize}px Inter, sans-serif`;
        const subLines = subheadline ? measureWrappedLines(ctx, subheadline, maxTextW).slice(0, 2) : [];
        const bodyFontSize = 19;
        ctx.font = `600 ${bodyFontSize}px Inter, sans-serif`;
        const bodyLines = bodyText ? measureWrappedLines(ctx, bodyText, maxTextW - 32).slice(0, 6) : [];

        const footerH = 40;
        const bodyBoxH = bodyLines.length > 0 ? bodyLines.length * (bodyFontSize + 9) + 34 : 0;
        const blockHeight = headLines.length * (headSize + 8) + subLines.length * (subFontSize + 6) + bodyBoxH + 34;
        let curY = bodyText
            ? Math.max(92, (h - footerH - blockHeight) * 0.48)
            : bgImageObj
                ? h - footerH - blockHeight - 10
                : Math.max(h * 0.64, h - footerH - blockHeight - 16);

        ctx.font = `900 ${headSize}px Inter, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.lineJoin = 'round';
        for (const line of headLines) {
            ctx.lineWidth = 7;
            ctx.strokeStyle = ink;
            ctx.strokeText(line, w / 2, curY, maxTextW);
            ctx.fillStyle = gold;
            ctx.fillText(line, w / 2, curY, maxTextW);
            curY += headSize + 8;
        }

        if (subLines.length > 0) {
            curY += 6;
            ctx.font = `700 ${subFontSize}px Inter, sans-serif`;
            for (const line of subLines) {
                ctx.lineWidth = 4;
                ctx.strokeStyle = ink;
                ctx.strokeText(line, w / 2, curY, maxTextW);
                ctx.fillStyle = cream;
                ctx.fillText(line, w / 2, curY, maxTextW);
                curY += subFontSize + 6;
            }
        }

        if (bodyLines.length > 0) {
            curY += 16;
            const bx = 32;
            const bw = w - 64;
            ctx.fillStyle = 'rgba(28, 25, 23, 0.82)';
            ctx.strokeStyle = gold;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(bx, curY, bw, bodyBoxH, 18);
            ctx.fill();
            ctx.stroke();

            let by = curY + 18;
            ctx.font = `600 ${bodyFontSize}px Inter, sans-serif`;
            ctx.fillStyle = '#FFFFFF';
            for (const bline of bodyLines) {
                ctx.fillText(bline, w / 2, by, bw - 32);
                by += bodyFontSize + 9;
            }
        }

        // Bottom brand strip
        ctx.fillStyle = 'rgba(28, 25, 23, 0.92)';
        ctx.fillRect(14, h - footerH - 12, w - 28, footerH);
        ctx.fillStyle = accent;
        ctx.fillRect(14, h - footerH - 12, 6, footerH);
        ctx.font = '700 13px Inter, sans-serif';
        ctx.fillStyle = cream;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(resolvedFooter, w / 2, h - footerH / 2 - 12, w - 56);
        ctx.restore();
        return true;
    }

    function renderYouTubeThumbnail({
        headline = 'BÍ MẬT KHÔNG AI NÓI',
        subheadline = '',
        badgeText = 'XEM NGAY',
        bgImageObj = null
    } = {}) {
        return renderPostImageCard({
            headline,
            subheadline,
            badgeText,
            bgImageObj,
            ratioKey: '16:9',
            showMascot: false
        });
    }

    async function exportFrameAsPngBlob(options = {}) {
        if (!canvasEl || !ctx) return null;
        const spec = getAspectRatioSpec(options.ratioKey || activeAspectRatio);
        const targetW = spec.w * 2;
        const targetH = spec.h * 2;
        const off = document.createElement('canvas');
        off.width = targetW;
        off.height = targetH;
        const offCtx = off.getContext('2d', { alpha: false });
        if (!offCtx) return null;

        const prevCanvas = canvasEl;
        const prevCtx = ctx;
        const prevScale = exportRenderScale;
        canvasEl = off;
        ctx = offCtx;
        exportRenderScale = 2;
        offCtx.save();
        offCtx.scale(2, 2);
        try {
            if (options.mode === 'post-card') {
                renderPostImageCard(options);
            } else {
                renderFrameAtTime(options.timeSec || 0);
            }
        } finally {
            offCtx.restore();
            canvasEl = prevCanvas;
            ctx = prevCtx;
            exportRenderScale = prevScale;
        }
        return new Promise((resolve) => {
            if (typeof off.toBlob === 'function') {
                off.toBlob((blob) => resolve(blob), 'image/png', 1.0);
            } else {
                resolve(null);
            }
        });
    }

    function getCachedBgmBuffer(targetCtx, style, duration) {
        if (style === 'none') return null;
        const roundedDur = Math.max(5, Math.ceil(duration));
        const key = `${style}:${targetCtx.sampleRate}:${roundedDur}`;
        if (bgmBufferCache.has(key)) return bgmBufferCache.get(key);

        const sampleRate = targetCtx.sampleRate;
        const length = Math.ceil(sampleRate * roundedDur);
        const buffer = targetCtx.createBuffer(1, length, sampleRate);
        const data = buffer.getChannelData(0);

        const presets = {
            upbeat: {
                chords: [
                    [261.63, 329.63, 392.0, 523.25],
                    [293.66, 369.99, 440.0, 587.33],
                    [329.63, 415.3, 493.88, 659.25],
                    [261.63, 329.63, 392.0, 523.25]
                ],
                beatDur: 1.4,
                gain: 0.1,
                arpHz: 4.0
            },
            lofi: {
                chords: [
                    [220.0, 261.63, 329.63, 392.0],
                    [174.61, 220.0, 261.63, 329.63],
                    [196.0, 246.94, 293.66, 349.23],
                    [164.81, 196.0, 246.94, 293.66]
                ],
                beatDur: 2.4,
                gain: 0.11,
                arpHz: 1.5
            },
            morning: {
                chords: [
                    [261.63, 329.63, 392.0, 493.88],
                    [349.23, 440.0, 523.25, 659.25],
                    [392.0, 493.88, 587.33, 698.46],
                    [261.63, 329.63, 392.0, 493.88]
                ],
                beatDur: 1.8,
                gain: 0.1,
                arpHz: 2.5
            },
            alert: {
                chords: [
                    [146.83, 220.0, 261.63, 349.23],
                    [130.81, 196.0, 246.94, 329.63],
                    [146.83, 220.0, 261.63, 349.23],
                    [116.54, 174.61, 220.0, 293.66]
                ],
                beatDur: 1.0,
                gain: 0.11,
                arpHz: 3.0
            },
            healing: {
                chords: [
                    [196.0, 246.94, 293.66, 392.0],
                    [220.0, 261.63, 329.63, 440.0],
                    [174.61, 220.0, 261.63, 349.23],
                    [196.0, 246.94, 293.66, 392.0]
                ],
                beatDur: 2.8,
                gain: 0.11,
                arpHz: 1.2
            }
        };

        const styleMap = { chill: 'lofi', story: 'healing', tension: 'alert' };
        const resolvedStyle = styleMap[style] || style;
        const preset = presets[resolvedStyle] || presets.upbeat;
        const { chords, beatDur, gain, arpHz } = preset;

        // Compute only ONE 4-chord cycle (~4-11s) and copy-tile across full duration (~20x-40x faster on 1-5 min videos!)
        const cycleDuration = Math.min(roundedDur, beatDur * chords.length);
        const cycleSamples = Math.max(1, Math.min(length, Math.ceil(sampleRate * cycleDuration)));
        const scaleFactor = Math.min(0.22, gain * 1.65);

        for (let i = 0; i < cycleSamples; i++) {
            const t = i / sampleRate;
            const chordIdx = Math.floor(t / beatDur) % chords.length;
            const chord = chords[chordIdx];
            const localT = t % beatDur;
            const env = Math.sin((Math.PI * localT) / beatDur);
            const arpIdx = Math.floor(t * arpHz) % chord.length;
            const arpEnv = Math.exp(-((t * arpHz) % 1) * 3.2);

            let pad = 0;
            for (let c = 0; c < chord.length - 1; c++) {
                pad += Math.sin(2 * Math.PI * chord[c] * t) + 0.35 * Math.sin(4 * Math.PI * chord[c] * t);
            }
            const melody =
                (Math.sin(2 * Math.PI * chord[arpIdx] * t) + 0.4 * Math.sin(4 * Math.PI * chord[arpIdx] * t)) *
                arpEnv *
                0.6;
            data[i] = ((pad / (chord.length - 1)) * 0.52 + melody) * env * scaleFactor;
        }
        if (cycleSamples < length) {
            const pattern = data.subarray(0, cycleSamples);
            for (let pos = cycleSamples; pos < length; pos += cycleSamples) {
                const remain = length - pos;
                data.set(remain >= cycleSamples ? pattern : pattern.subarray(0, remain), pos);
            }
        }

        if (bgmBufferCache.size > 10) {
            const first = bgmBufferCache.keys().next().value;
            bgmBufferCache.delete(first);
        }
        bgmBufferCache.set(key, buffer);
        return buffer;
    }

    function clearScheduledAudio() {
        useHtmlAudioClock = false;
        htmlAudioStarted = false;
        if (previewAudioEl && !previewAudioEl.paused) {
            try {
                previewAudioEl.pause();
            } catch (_) {}
        }
        activeAudioSources.forEach((src) => {
            try {
                src.stop();
                src.disconnect();
            } catch (_) {}
        });
        activeAudioSources = [];
        if (previewBgmSource) {
            try {
                previewBgmSource.stop();
                previewBgmSource.disconnect();
            } catch (_) {}
            previewBgmSource = null;
        }
    }

    function stopTimers() {
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        if (bgTimerId) {
            clearInterval(bgTimerId);
            bgTimerId = null;
        }
    }

    function pausePlayback() {
        playbackRunId++;
        if (!isPlaying || isRecording) return;
        pausedAt = getCurrentTime();
        isPlaying = false;
        stopTimers();
        clearScheduledAudio();
        pauseAllSceneVideos(null);
        if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
    }

    function stopPlayback({ resetToZero = true } = {}) {
        playbackRunId++;
        isPlaying = false;
        stopTimers();
        clearScheduledAudio();
        pauseAllSceneVideos(null);
        if (activeRecorder && activeRecorder.state !== 'inactive') {
            try {
                activeRecorder.onstop = null;
                activeRecorder.stop();
            } catch (_) {}
        }
        activeRecorder = null;
        isRecording = false;
        if (resetToZero) {
            pausedAt = 0;
            playbackOffset = 0;
            if (studioScenes.length > 0) renderFrameAtTime(0);
        }
        if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
    }

    function seekTo(seconds) {
        if (studioScenes.length === 0 || isRecording) return;
        const clamped = Math.max(0, Math.min(totalDuration, Number(seconds) || 0));
        const wasPlaying = isPlaying;
        if (wasPlaying) {
            isPlaying = false;
            stopTimers();
            clearScheduledAudio();
        }
        pausedAt = clamped;
        renderFrameAtTime(clamped);
        if (wasPlaying) {
            startPlayback({ startAt: clamped, bgmStyle: currentBgmStyle });
        } else if (callbacks.onStateChange) {
            callbacks.onStateChange(getPlaybackState());
        }
    }

    let currentBgmStyle = 'upbeat';
    let cachedFastFormat = undefined;
    let cachedRecordMix = { key: '', buffer: null };

    function prepareForExportSync() {
        const ctxAudio = unlockAudioSync({ skipHtmlAudio: true });
        let keepOsc = null;
        let keepGain = null;
        try {
            keepOsc = ctxAudio.createOscillator();
            keepGain = ctxAudio.createGain();
            keepOsc.frequency.value = 440;
            keepGain.gain.value = 0.0002;
            keepOsc.connect(keepGain);
            keepGain.connect(ctxAudio.destination);
            keepOsc.start();
        } catch (_) {}

        return {
            release: () => {
                try {
                    if (keepOsc) {
                        keepOsc.stop();
                        keepOsc.disconnect();
                    }
                    if (keepGain) keepGain.disconnect();
                } catch (_) {}
            }
        };
    }

    let cachedMediabunny = undefined;
    const cachedSfxSamples = new Map();

    function getCachedSfxBuffer(targetCtx, sfxType) {
        if (!targetCtx || !sfxType || sfxType === 'none') return null;
        const type = String(sfxType).toLowerCase();
        if (!['pop', 'click', 'whoosh', 'ding', 'paper_flip', 'marker', 'stamp', 'sub_drop', 'chime', 'glitch'].includes(type)) return null;

        const sr = targetCtx.sampleRate || 44100;
        const cacheKey = `${type}:${sr}`;
        let samples = cachedSfxSamples.get(cacheKey);

        if (!samples) {
            let dur = 0.08;
            if (type === 'click') dur = 0.045;
            else if (type === 'whoosh') dur = 0.22;
            else if (type === 'paper_flip') dur = 0.19;
            else if (type === 'marker') dur = 0.18;
            else if (type === 'stamp' || type === 'sub_drop') dur = 0.32;
            else if (type === 'chime' || type === 'ding') dur = 0.34;
            else if (type === 'glitch') dur = 0.14;

            const len = Math.max(1, Math.floor(sr * dur));
            samples = new Float32Array(len);
            for (let i = 0; i < len; i++) {
                const t = i / sr;
                const progress = i / len;
                let v = 0;
                if (type === 'pop') {
                    const freq = 340 + 440 * progress;
                    const env = Math.sin(Math.min(1, progress / 0.15) * Math.PI * 0.5) * Math.exp(-progress * 6.5);
                    v = Math.sin(2 * Math.PI * freq * t) * env * 0.075;
                } else if (type === 'click') {
                    const env = Math.exp(-progress * 14);
                    v = (Math.sin(2 * Math.PI * 1650 * t) * 0.65 + Math.sin(2 * Math.PI * 2450 * t) * 0.35) * env * 0.06;
                } else if (type === 'whoosh') {
                    const env = Math.sin(Math.PI * progress) * Math.exp(-progress * 1.4);
                    const noise = Math.sin(i * 12.9898 + t * 900) * 0.45 + Math.sin(t * (260 - 110 * progress) * Math.PI * 2) * 0.55;
                    v = noise * env * 0.055;
                } else if (type === 'paper_flip') {
                    const env = Math.sin(Math.min(1, progress / 0.18) * Math.PI * 0.5) * Math.exp(-progress * 4.5);
                    const crisp = Math.sin(i * 41.321) * 0.55 + Math.sin(i * 19.17) * 0.45;
                    v = crisp * env * 0.065;
                } else if (type === 'marker') {
                    const env = Math.sin(Math.PI * progress) * 0.85;
                    const sweep = Math.sin(2 * Math.PI * (740 + 420 * progress) * t) * 0.35 + Math.sin(i * 27.91) * 0.65;
                    v = sweep * env * 0.048;
                } else if (type === 'stamp' || type === 'sub_drop') {
                    const f = type === 'sub_drop' ? 120 * Math.pow(0.32, progress) : 165 * Math.pow(0.28, progress);
                    const env = Math.exp(-progress * 4.8);
                    const punch = Math.sin(2 * Math.PI * f * t) * 0.85 + Math.sin(i * 15.7) * Math.exp(-progress * 18) * 0.35;
                    v = punch * env * 0.11;
                } else if (type === 'glitch') {
                    const stepF = [880, 1320, 620, 1760][Math.floor(progress * 8) % 4];
                    v = (Math.sin(2 * Math.PI * stepF * t) > 0 ? 1 : -1) * Math.exp(-progress * 5) * 0.045;
                } else if (type === 'ding' || type === 'chime') {
                    const f1 = type === 'chime' ? 1046.5 : 880;
                    const env = Math.sin(Math.min(1, progress / 0.06) * Math.PI * 0.5) * Math.exp(-progress * 4.6);
                    v = (Math.sin(2 * Math.PI * f1 * t) * 0.68 + Math.sin(2 * Math.PI * (f1 * 1.5) * t) * 0.32) * env * 0.062;
                }
                samples[i] = Math.max(-0.22, Math.min(0.22, v));
            }
            cachedSfxSamples.set(cacheKey, samples);
        }

        const buf = targetCtx.createBuffer(1, samples.length, sr);
        buf.getChannelData(0).set(samples);
        return buf;
    }

    function collectSceneFoleyEvents(scene, idx) {
        const dur = Number(scene?.duration) || 3;
        const events = [];
        const entrySfx = scene?.motionCue?.sfx || (idx === 0 ? 'paper_flip' : 'whoosh');
        if (entrySfx && entrySfx !== 'none') {
            events.push({ offsetSec: idx === 0 ? 0.05 : 0, sfx: entrySfx, gain: 0.95 });
        }
        const isExplainer = scene?.visualStyle === 'explainer-pro' || String(scene?.motionCue?.layout || '').startsWith('explainer-');
        if (isExplainer && dur >= 2.2) {
            events.push({ offsetSec: dur * 0.28, sfx: idx === 0 ? 'whoosh' : 'marker', gain: 0.72 });
            if (scene?.motionCue?.crossOut) {
                events.push({ offsetSec: dur * 0.48, sfx: 'stamp', gain: 0.92 });
            } else if (scene?.isLastScene) {
                events.push({ offsetSec: dur * 0.62, sfx: 'chime', gain: 0.8 });
            } else {
                events.push({ offsetSec: dur * 0.55, sfx: 'pop', gain: 0.68 });
            }
        }
        return events;
    }

    async function renderMixedOfflineAudioBuffer(bgmStyle, targetSampleRate = 44100, numChannels = 1) {
        const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
        if (typeof OfflineCtx === 'undefined' || studioScenes.length === 0 || totalDuration <= 0) {
            return null;
        }
        const sr = Math.max(22050, parseInt(targetSampleRate, 10) || 44100);
        const channels = numChannels === 2 ? 2 : 1;
        const totalSamples = Math.max(1, Math.ceil(totalDuration * sr));
        const offlineCtx = new OfflineCtx(channels, totalSamples, sr);

        let masterDest = offlineCtx.destination;
        // Transparent protective peak limiter (prevents volume pumping/stuttering while avoiding clipping)
        if (typeof offlineCtx.createDynamicsCompressor === 'function') {
            try {
                const comp = offlineCtx.createDynamicsCompressor();
                if (comp.threshold) comp.threshold.value = -1.5;
                if (comp.knee) comp.knee.value = 4;
                if (comp.ratio) comp.ratio.value = 2.0;
                if (comp.attack) comp.attack.value = 0.005;
                if (comp.release) comp.release.value = 0.25;
                comp.connect(offlineCtx.destination);
                masterDest = comp;
            } catch (_) {
                masterDest = offlineCtx.destination;
            }
        }

        let sceneStart = 0;
        studioScenes.forEach((scene, idx) => {
            if (scene.audioBuffer) {
                const src = offlineCtx.createBufferSource();
                src.buffer = scene.audioBuffer;
                src.playbackRate.value = scene.playbackRate || scene.speechRate || 1.0;
                src.connect(masterDest);
                src.start(sceneStart);
            }
            collectSceneFoleyEvents(scene, idx).forEach((ev) => {
                const when = sceneStart + ev.offsetSec;
                if (when >= totalDuration - 0.05) return;
                const sfxBuf = getCachedSfxBuffer(offlineCtx, ev.sfx);
                if (!sfxBuf) return;
                const sfxNode = offlineCtx.createBufferSource();
                sfxNode.buffer = sfxBuf;
                const g = offlineCtx.createGain();
                g.gain.value = ev.gain;
                sfxNode.connect(g);
                g.connect(masterDest);
                sfxNode.start(Math.max(0, when));
            });
            sceneStart += scene.duration;
        });

        const activeBgmBuffer = bgmStyle === 'custom' && customBgmBuffer ? customBgmBuffer : getCachedBgmBuffer(offlineCtx, bgmStyle, totalDuration);
        if (activeBgmBuffer && bgmStyle !== 'none') {
            const bgmNode = offlineCtx.createBufferSource();
            bgmNode.buffer = activeBgmBuffer;
            bgmNode.loop = true;

            // Sidechain auto-ducking: gently lower BGM when voiceover is speaking
            const bgmGain = offlineCtx.createGain();
            const baseVol = Math.max(0.05, bgmMasterVolume);
            const hasAnyVoice = studioScenes.some((sc) => Boolean(sc.audioBuffer));
            bgmGain.gain.setValueAtTime(hasAnyVoice ? 0.32 * baseVol : 0.85 * baseVol, 0);
            let tCursor = 0;
            studioScenes.forEach((sc) => {
                if (sc.audioBuffer) {
                    bgmGain.gain.setTargetAtTime(0.28 * baseVol, tCursor, 0.08);
                    bgmGain.gain.setTargetAtTime(0.75 * baseVol, Math.max(tCursor, tCursor + sc.duration - 0.18), 0.12);
                } else {
                    bgmGain.gain.setTargetAtTime(0.85 * baseVol, tCursor, 0.12);
                }
                tCursor += sc.duration;
            });

            bgmNode.connect(bgmGain);
            bgmGain.connect(masterDest);
            bgmNode.start(0);
        }

        return offlineCtx.startRendering();
    }

    function bufferHasAudibleAudio(audioBuffer) {
        if (!audioBuffer || audioBuffer.length === 0) return false;
        const ch = audioBuffer.getChannelData(0);
        const step = Math.max(1, Math.floor(ch.length / 4000));
        for (let i = 0; i < ch.length; i += step) {
            if (Math.abs(ch[i]) > 0.0005) return true;
        }
        return false;
    }

    async function loadMediabunnyTools(quality = '1080p') {
        const preset = getExportPreset(quality);
        if (cachedMediabunny && cachedMediabunny.quality === quality) return cachedMediabunny;
        if (cachedMediabunny === null) return null;
        if (typeof global.VideoEncoder === 'undefined' || typeof global.OfflineAudioContext === 'undefined') {
            cachedMediabunny = null;
            return null;
        }

        let mb = global.Mediabunny || null;
        let aacExt = global.MediabunnyAacEncoder || null;

        if (!mb || typeof mb.Output !== 'function') {
            try {
                mb = await import('https://cdn.jsdelivr.net/npm/mediabunny/+esm');
            } catch (_) {
                mb = null;
            }
        }
        if (!mb || typeof mb.Output !== 'function') {
            cachedMediabunny = null;
            return null;
        }

        try {
            let canAvc = false;
            try {
                canAvc = await mb.canEncodeVideo('avc', {
                    width: preset.width,
                    height: preset.height,
                    bitrate: preset.bitrate
                });
            } catch (_) {
                canAvc = false;
            }
            if (!canAvc) {
                canAvc = await mb.canEncodeVideo('avc').catch(() => false);
            }
            if (!canAvc) {
                cachedMediabunny = null;
                return null;
            }
            let canNativeAac = false;
            try {
                canNativeAac = await mb.canEncodeAudio('aac');
            } catch (_) {
                canNativeAac = false;
            }
            let usedWasmAac = false;
            if (!canNativeAac) {
                if (!aacExt || typeof aacExt.registerAacEncoder !== 'function') {
                    try {
                        aacExt = await import('https://cdn.jsdelivr.net/npm/@mediabunny/aac-encoder/+esm');
                    } catch (_) {
                        aacExt = null;
                    }
                }
                if (aacExt && typeof aacExt.registerAacEncoder === 'function') {
                    aacExt.registerAacEncoder();
                    usedWasmAac = true;
                    canNativeAac = await mb.canEncodeAudio('aac').catch(() => false);
                }
            }
            if (!canNativeAac) {
                cachedMediabunny = null;
                return null;
            }
            cachedMediabunny = { mb, usedWasmAac, quality };
            return cachedMediabunny;
        } catch (err) {
            console.warn('Mediabunny init failed:', err);
            cachedMediabunny = null;
            return null;
        }
    }

    async function exportWithMediabunny({ bgmStyle = 'upbeat', quality = '1080p', onProgress = null, signal = null } = {}) {
        const tools = await loadMediabunnyTools(quality);
        if (!tools || studioScenes.length === 0 || !previewCanvasEl) return null;
        const { mb, usedWasmAac } = tools;

        stopPlayback({ resetToZero: false });
        isRecording = true;
        if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());

        const exportSession = beginExportCanvasSession(quality);
        try {
            const { exportCanvas, preset } = exportSession;
            if (onProgress) onProgress(5, `Đang trộn âm thanh Stereo & chuẩn bị ${preset.label} (${preset.width}×${preset.height})...`);
            const mixedStereo = await renderMixedOfflineAudioBuffer(bgmStyle, 48000, 2);
            if (!mixedStereo) throw new Error('Không khởi tạo được luồng âm thanh Stereo.');
            if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const hasAudioSignal = bufferHasAudibleAudio(mixedStereo);

            const output = new mb.Output({
                format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
                target: new mb.BufferTarget()
            });

            const videoSource = new mb.CanvasSource(exportCanvas, {
                codec: 'avc',
                bitrate: preset.bitrate
            });
            const audioSource = new mb.AudioBufferSource({
                codec: 'aac',
                bitrate: mb.QUALITY_HIGH || 128_000
            });

            output.addVideoTrack(videoSource);
            output.addAudioTrack(audioSource);
            await output.start();

            if (onProgress) onProgress(12, usedWasmAac ? 'Đang nén AAC Audio chuẩn Mobile (WASM)...' : 'Đang nén AAC Audio...');
            await audioSource.add(mixedStereo);
            audioSource.close();

            const fps = 30;
            const frameDur = 1 / fps;
            const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));
            const needVideoSeek = hasVideoClipScenes();

            for (let f = 0; f < totalFrames; f++) {
                if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
                const t = Math.min(Math.max(0, totalDuration - 0.001), f * frameDur);
                if (needVideoSeek) {
                    await syncActiveVideoForExportAtTime(t);
                }
                renderFrameAtTime(t);
                await videoSource.add(t, frameDur);

                if (f % 8 === 0) {
                    const pct = 18 + Math.round(((f + 1) / totalFrames) * 77);
                    if (onProgress) onProgress(pct, `Đang xuất ${preset.label} (${f + 1}/${totalFrames} khung hình)...`);
                }
            }

            videoSource.close();
            if (onProgress) onProgress(97, 'Đang đóng gói file .MP4 Full HD...');
            await output.finalize();

            const outBuffer = output.target?.buffer;
            if (!outBuffer || outBuffer.byteLength < 1024) {
                throw new Error('File MP4 xuất ra quá nhỏ hoặc bị hỏng, đang chuyển bộ xuất dự phòng...');
            }

            return {
                blob: new Blob([outBuffer], { type: 'video/mp4' }),
                mimeType: 'video/mp4',
                ext: 'mp4',
                hasAudio: hasAudioSignal,
                width: preset.width,
                height: preset.height,
                engineLabel: `${preset.label} • ${usedWasmAac ? 'H.264 + AAC WASM' : 'H.264 + AAC'}`
            };
        } finally {
            exportSession.release();
            renderFrameAtTime(0);
            isRecording = false;
            if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
        }
    }

    const lazyExternalLoaded = new Map();
    function loadOptionalExternalScript(url, timeoutMs = 4500) {
        if (!url || typeof document === 'undefined') return Promise.resolve(false);
        if (lazyExternalLoaded.has(url)) return lazyExternalLoaded.get(url);
        const p = new Promise((resolve) => {
            const existing = document.querySelector(`script[src="${url}"]`);
            if (existing) {
                resolve(true);
                return;
            }
            let settled = false;
            const done = (ok) => {
                if (settled) return;
                settled = true;
                resolve(ok);
            };
            const timer = setTimeout(() => done(false), timeoutMs);
            const s = document.createElement('script');
            s.src = url;
            s.async = true;
            s.onload = () => {
                clearTimeout(timer);
                done(true);
            };
            s.onerror = () => {
                clearTimeout(timer);
                done(false);
            };
            document.head?.appendChild(s);
        });
        lazyExternalLoaded.set(url, p);
        return p;
    }

    async function ensureOptionalExportMuxers() {
        await Promise.all([
            typeof global.Mp4Muxer !== 'undefined' ? Promise.resolve(true) : loadOptionalExternalScript('https://cdn.jsdelivr.net/npm/mp4-muxer@5/build/mp4-muxer.js', 5000),
            typeof global.WebMMuxer !== 'undefined' ? Promise.resolve(true) : loadOptionalExternalScript('https://cdn.jsdelivr.net/npm/webm-muxer@5/build/webm-muxer.js', 5000)
        ]);
    }

    async function probeFastExportFormat(quality = '1080p') {
        const preset = getExportPreset(quality);
        if (cachedFastFormat && cachedFastFormat.quality === quality) return cachedFastFormat;
        if (cachedFastFormat === null) return null;

        // Priority 1: Mediabunny MP4 (supports BOTH native AAC & @mediabunny/aac-encoder WASM AAC on Android Chrome & iOS Safari!)
        const mbTools = await loadMediabunnyTools(quality);
        if (mbTools) {
            cachedFastFormat = {
                container: 'mediabunny-mp4',
                mimeType: 'video/mp4',
                quality,
                preset
            };
            return cachedFastFormat;
        }

        await ensureOptionalExportMuxers();

        const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
        if (
            typeof global.VideoEncoder === 'undefined' ||
            typeof global.AudioEncoder === 'undefined' ||
            typeof global.VideoFrame === 'undefined' ||
            typeof global.AudioData === 'undefined' ||
            typeof OfflineCtx === 'undefined'
        ) {
            cachedFastFormat = null;
            return null;
        }

        const fps = 30;
        const isIOS =
            /iPad|iPhone|iPod/.test(global.navigator?.userAgent || '') ||
            (global.navigator?.platform === 'MacIntel' && (global.navigator?.maxTouchPoints || 0) > 1);
        const isMobile =
            isIOS || /Android|webOS|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(global.navigator?.userAgent || '');
        const canNativeMp4Record =
            typeof global.MediaRecorder !== 'undefined' &&
            (MediaRecorder.isTypeSupported('video/mp4') || MediaRecorder.isTypeSupported('video/mp4;codecs=avc1,mp4a.40.2'));

        let chosenFormat = null;

        if (typeof global.Mp4Muxer !== 'undefined') {
            // Level 4.0 / 4.2 High/Main/Baseline first for 1080x1920 Full HD, then Level 3.1 fallback
            const h264Candidates = preset.width > 720
                ? ['avc1.640028', 'avc1.4d0028', 'avc1.420028', 'avc1.64002a', 'avc1.42001f', 'avc1.4d001f']
                : ['avc1.42001f', 'avc1.4d001f', 'avc1.42001e'];
            const aacProfiles = [
                { numberOfChannels: 2, sampleRate: 48000, bitrate: 128_000 },
                { numberOfChannels: 2, sampleRate: 44100, bitrate: 128_000 },
                { numberOfChannels: 1, sampleRate: 48000, bitrate: 96_000 },
                { numberOfChannels: 1, sampleRate: 44100, bitrate: 96_000 }
            ];
            outerMp4: for (const h264Codec of h264Candidates) {
                const vCfg = {
                    codec: h264Codec,
                    width: preset.width,
                    height: preset.height,
                    bitrate: preset.bitrate,
                    framerate: fps,
                    avc: { format: 'avc' }
                };
                const vSup = await VideoEncoder.isConfigSupported(vCfg).catch(() => ({ supported: false }));
                if (!vSup.supported) continue;

                for (const aProf of aacProfiles) {
                    const baseAac = {
                        codec: 'mp4a.40.2',
                        sampleRate: aProf.sampleRate,
                        numberOfChannels: aProf.numberOfChannels,
                        bitrate: aProf.bitrate
                    };
                    const aSupRaw = await AudioEncoder.isConfigSupported({ ...baseAac, aac: { format: 'aac' } }).catch(() => ({ supported: false }));
                    if (aSupRaw.supported) {
                        chosenFormat = {
                            container: 'mp4',
                            mimeType: 'video/mp4',
                            quality,
                            preset,
                            videoConfig: vCfg,
                            audioConfig: { ...baseAac, aac: { format: 'aac' } }
                        };
                        break outerMp4;
                    }
                    const aSupPlain = await AudioEncoder.isConfigSupported(baseAac).catch(() => ({ supported: false }));
                    if (aSupPlain.supported) {
                        chosenFormat = {
                            container: 'mp4',
                            mimeType: 'video/mp4',
                            quality,
                            preset,
                            videoConfig: vCfg,
                            audioConfig: baseAac
                        };
                        break outerMp4;
                    }
                }
            }
        }

        // On mobile (iOS & Android), prefer native MediaRecorder MP4 over WebM/Opus so phone galleries preserve sound
        if (!chosenFormat && typeof global.WebMMuxer !== 'undefined' && !(isMobile && canNativeMp4Record)) {
            const vpCandidates = [
                { codec: 'vp09.00.10.08', muxerCodec: 'V_VP9' },
                { codec: 'vp8', muxerCodec: 'V_VP8' }
            ];
            const opusChannels = [2, 1];
            outerWebm: for (const vp of vpCandidates) {
                const vCfg = {
                    codec: vp.codec,
                    width: preset.width,
                    height: preset.height,
                    bitrate: preset.bitrate,
                    framerate: fps
                };
                const vSup = await VideoEncoder.isConfigSupported(vCfg).catch(() => ({ supported: false }));
                if (!vSup.supported) continue;

                for (const ch of opusChannels) {
                    const aCfg = {
                        codec: 'opus',
                        sampleRate: 48000,
                        numberOfChannels: ch,
                        bitrate: ch === 2 ? 128_000 : 96_000
                    };
                    const aSup = await AudioEncoder.isConfigSupported(aCfg).catch(() => ({ supported: false }));
                    if (aSup.supported) {
                        chosenFormat = {
                            container: 'webm',
                            mimeType: 'video/webm',
                            quality,
                            preset,
                            muxerCodec: vp.muxerCodec,
                            videoConfig: vCfg,
                            audioConfig: aCfg
                        };
                        break outerWebm;
                    }
                }
            }
        }

        cachedFastFormat = chosenFormat;
        return chosenFormat;
    }

    function canFastExportSync() {
        return Boolean(cachedFastFormat);
    }

    async function prebuildExportAssets(bgmStyle = 'upbeat', quality = '1080p') {
        const ctxAudio = ensureAudioContext();
        const targetSr = ctxAudio.sampleRate || 44100;
        const mixKey = `${bgmStyle}:${bgmMasterVolume}:${customBgmLabel}:${studioScenes.length}:${totalDuration.toFixed(3)}:${targetSr}`;
        const tasks = [probeFastExportFormat(quality)];
        if (cachedRecordMix.key !== mixKey && studioScenes.length > 0 && totalDuration > 0) {
            tasks.push(
                renderMixedOfflineAudioBuffer(bgmStyle, targetSr)
                    .then((buf) => {
                        if (buf) cachedRecordMix = { key: mixKey, buffer: buf };
                    })
                    .catch(() => {})
            );
        }
        await Promise.all(tasks);
    }

    async function fastExportVideo({ bgmStyle = 'upbeat', quality = '1080p', onProgress = null, signal = null } = {}) {
        if (studioScenes.length === 0 || !previewCanvasEl) {
            return null;
        }

        const fps = 30;
        let chosenFormat = await probeFastExportFormat(quality);
        if (!chosenFormat) {
            return null;
        }

        if (chosenFormat.container === 'mediabunny-mp4') {
            try {
                const mbRes = await exportWithMediabunny({ bgmStyle, quality, onProgress, signal });
                if (mbRes && mbRes.blob) return mbRes;
            } catch (mbErr) {
                if (mbErr?.name === 'AbortError') throw mbErr;
                console.warn('Mediabunny MP4 export failed, trying fallback:', mbErr);
                cachedMediabunny = null;
                cachedFastFormat = undefined;
                chosenFormat = await probeFastExportFormat(quality);
                if (!chosenFormat) return null;
            }
        }

        stopPlayback({ resetToZero: false });
        isRecording = true;
        if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());

        let videoEncoder = null;
        let audioEncoder = null;
        const exportSession = beginExportCanvasSession(quality);

        try {
            const { exportCanvas, preset } = exportSession;
            const sampleRate = chosenFormat.audioConfig.sampleRate;
            const numChannels = chosenFormat.audioConfig.numberOfChannels;
            if (onProgress) onProgress(5, `Đang trộn âm thanh (${preset.label} · ${chosenFormat.container.toUpperCase()})...`);

            // 1. Offline Audio Rendering (~0.1s for a 30s video)
            const mixedAudio = await renderMixedOfflineAudioBuffer(bgmStyle, sampleRate, numChannels);
            if (!mixedAudio) throw new Error('Không khởi tạo được luồng âm thanh Offline.');
            if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');

            // 2. Setup MP4 or WebM Muxer & Encoders
            const muxer =
                chosenFormat.container === 'mp4'
                    ? new Mp4Muxer.Muxer({
                          target: new Mp4Muxer.ArrayBufferTarget(),
                          video: {
                              codec: 'avc',
                              width: preset.width,
                              height: preset.height,
                              frameRate: fps
                          },
                          audio: {
                              codec: 'aac',
                              numberOfChannels: numChannels,
                              sampleRate
                          },
                          fastStart: 'in-memory',
                          firstTimestampBehavior: 'offset'
                      })
                    : new WebMMuxer.Muxer({
                          target: new WebMMuxer.ArrayBufferTarget(),
                          video: {
                              codec: chosenFormat.muxerCodec,
                              width: preset.width,
                              height: preset.height,
                              frameRate: fps
                          },
                          audio: {
                              codec: 'A_OPUS',
                              sampleRate,
                              numberOfChannels: numChannels
                          },
                          firstTimestampBehavior: 'offset'
                      });

            let encodeErr = null;
            let audioChunksEncoded = 0;
            videoEncoder = new VideoEncoder({
                output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
                error: (e) => {
                    encodeErr = e;
                }
            });
            videoEncoder.configure(chosenFormat.videoConfig);

            audioEncoder = new AudioEncoder({
                output: (chunk, meta) => {
                    audioChunksEncoded++;
                    muxer.addAudioChunk(chunk, meta);
                },
                error: (e) => {
                    encodeErr = e;
                }
            });
            audioEncoder.configure(chosenFormat.audioConfig);

            // 3. Encode Audio in small hardware-friendly 2048-frame chunks
            if (onProgress) onProgress(15, 'Đang nén luồng âm thanh...');
            const ch0 = mixedAudio.getChannelData(0);
            const ch1 = numChannels === 2 && mixedAudio.numberOfChannels > 1 ? mixedAudio.getChannelData(1) : ch0;
            const audioChunkFrames = 2048;
            for (let offset = 0; offset < ch0.length; offset += audioChunkFrames) {
                if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
                if (encodeErr) throw encodeErr;

                const frameCount = Math.min(ch0.length - offset, audioChunkFrames);
                const slice0 = ch0.subarray(offset, offset + frameCount);
                let audioPayload = slice0;
                if (numChannels === 2) {
                    const stereo = new Float32Array(frameCount * 2);
                    stereo.set(slice0, 0);
                    stereo.set(ch1.subarray(offset, offset + frameCount), frameCount);
                    audioPayload = stereo;
                }

                const audioData = new AudioData({
                    format: 'f32-planar',
                    sampleRate,
                    numberOfFrames: frameCount,
                    numberOfChannels: numChannels,
                    timestamp: Math.round((offset / sampleRate) * 1_000_000),
                    data: audioPayload
                });
                audioEncoder.encode(audioData);
                audioData.close();

                if (audioEncoder.encodeQueueSize > 8) {
                    await new Promise((r) => setTimeout(r, 4));
                }
            }

            // 4. Render & Encode Video Frames (~8-10x faster than realtime)
            const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));
            const frameDurationUs = Math.round(1_000_000 / fps);
            const needVideoSeek = hasVideoClipScenes();

            for (let f = 0; f < totalFrames; f++) {
                if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
                if (encodeErr) throw encodeErr;

                const t = Math.min(Math.max(0, totalDuration - 0.001), f / fps);
                if (needVideoSeek) {
                    await syncActiveVideoForExportAtTime(t);
                }
                renderFrameAtTime(t);

                const videoFrame = new VideoFrame(exportCanvas, {
                    timestamp: Math.round((f / fps) * 1_000_000),
                    duration: frameDurationUs
                });
                videoEncoder.encode(videoFrame, { keyFrame: f % (fps * 2) === 0 });
                videoFrame.close();

                if (videoEncoder.encodeQueueSize > 8 || f % 10 === 0) {
                    const pct = 18 + Math.round(((f + 1) / totalFrames) * 77);
                    if (onProgress) onProgress(pct, `Đang xuất ${preset.label} (${f + 1}/${totalFrames} khung hình)...`);
                    while (videoEncoder.encodeQueueSize > 8) {
                        await new Promise((r) => setTimeout(r, 8));
                    }
                    if (f % 10 === 0) {
                        await new Promise((r) => setTimeout(r, 0));
                    }
                }
            }

            if (onProgress) onProgress(97, `Đang đóng gói file .${chosenFormat.container}...`);
            await videoEncoder.flush();
            await audioEncoder.flush();
            if (encodeErr) throw encodeErr;
            if (audioChunksEncoded === 0) {
                throw new Error('Trình duyệt không xuất được track âm thanh qua WebCodecs.');
            }

            muxer.finalize();

            return {
                blob: new Blob([muxer.target.buffer], { type: chosenFormat.mimeType }),
                mimeType: chosenFormat.mimeType,
                ext: chosenFormat.container === 'webm' ? 'webm' : 'mp4',
                hasAudio: audioChunksEncoded > 0,
                width: preset.width,
                height: preset.height,
                engineLabel: `${preset.label} • WebCodecs`
            };
        } finally {
            exportSession.release();
            renderFrameAtTime(0);
            isRecording = false;
            try {
                if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close();
            } catch (_) {}
            try {
                if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close();
            } catch (_) {}
            if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
        }
    }

    function getCachedMixedPreviewWavUrl(bgmStyle) {
        if (studioScenes.length === 0 || totalDuration <= 0) return '';
        const cacheKey = `${bgmStyle}:${bgmMasterVolume.toFixed(2)}:${customBgmLabel}:${scenesSignature}`;
        return mixedPreviewCache.key === cacheKey && mixedPreviewCache.url ? mixedPreviewCache.url : '';
    }

    async function prepareMixedPreviewWavUrl(bgmStyle) {
        const cached = getCachedMixedPreviewWavUrl(bgmStyle);
        if (cached) return cached;
        const targetSr = ensureAudioContext()?.sampleRate || 44100;
        const mixKey = `${bgmStyle}:${bgmMasterVolume.toFixed(2)}:${customBgmLabel}:${scenesSignature}:${targetSr}`;
        let rendered = cachedRecordMix.key === mixKey && cachedRecordMix.buffer ? cachedRecordMix.buffer : null;
        if (!rendered) {
            rendered = await renderMixedOfflineAudioBuffer(bgmStyle, targetSr);
            if (!rendered) return '';
            cachedRecordMix = { key: mixKey, buffer: rendered };
        }

        const cacheKey = `${bgmStyle}:${bgmMasterVolume.toFixed(2)}:${customBgmLabel}:${scenesSignature}`;
        const wavBlob = encodeAudioBufferToWavBlob(rendered);
        const nextUrl = URL.createObjectURL(wavBlob);
        revokeMixedPreviewCache();
        mixedPreviewCache = { key: cacheKey, url: nextUrl };
        return nextUrl;
    }

    function startRecordingSync({ bgmStyle = 'upbeat', quality = '1080p', onRecordComplete = null, onRecordProgress = null, onRecordError = null } = {}) {
        if (studioScenes.length === 0 || totalDuration <= 0 || !previewCanvasEl) {
            if (onRecordError) onRecordError(new Error('Chưa có cảnh hoặc thời lượng hợp lệ để xuất video.'));
            return;
        }

        // 100% SYNCHRONOUS setup inside user tap gesture (zero awaits before activeRecorder.start) so iOS Safari & Android Chrome never mute audio
        stopPlayback({ resetToZero: false });
        const runId = ++playbackRunId;
        currentBgmStyle = bgmStyle;

        const ctxAudio = unlockAudioSync({ skipHtmlAudio: true });
        isPlaying = true;
        isRecording = true;
        useHtmlAudioClock = false;
        playbackOffset = 0;
        pausedAt = 0;

        let destNode = null;
        let recordMonitorGain = null;
        try {
            destNode = ctxAudio.createMediaStreamDestination();
            recordMonitorGain = ctxAudio.createGain();
            recordMonitorGain.gain.value = 0.002;
            recordMonitorGain.connect(ctxAudio.destination);
        } catch (audioErr) {
            isPlaying = false;
            isRecording = false;
            if (onRecordError) onRecordError(audioErr);
            return;
        }

        const nowAudioT = ctxAudio.currentTime;
        const targetSr = ctxAudio.sampleRate || 44100;
        const mixKey = `${bgmStyle}:${bgmMasterVolume.toFixed(2)}:${customBgmLabel}:${scenesSignature}:${targetSr}`;

        if (cachedRecordMix.key === mixKey && cachedRecordMix.buffer) {
            const singleMixNode = ctxAudio.createBufferSource();
            singleMixNode.buffer = cachedRecordMix.buffer;
            singleMixNode.connect(destNode);
            if (recordMonitorGain) singleMixNode.connect(recordMonitorGain);
            singleMixNode.start(nowAudioT);
            activeAudioSources.push(singleMixNode);
        } else {
            // Synchronous fallback scheduling when prebuild cache misses (e.g. user changed BGM right before Export)
            let sceneStart = 0;
            studioScenes.forEach((scene) => {
                if (scene.audioBuffer) {
                    const src = ctxAudio.createBufferSource();
                    src.buffer = scene.audioBuffer;
                    src.playbackRate.value = scene.playbackRate || scene.speechRate || 1.0;
                    src.connect(destNode);
                    if (recordMonitorGain) src.connect(recordMonitorGain);
                    src.start(nowAudioT + sceneStart);
                    activeAudioSources.push(src);
                }
                sceneStart += scene.duration;
            });

            const bgmBuffer = bgmStyle === 'custom' && customBgmBuffer ? customBgmBuffer : getCachedBgmBuffer(ctxAudio, bgmStyle, totalDuration);
            if (bgmBuffer && bgmStyle !== 'none') {
                const bgmNode = ctxAudio.createBufferSource();
                bgmNode.buffer = bgmBuffer;
                bgmNode.loop = true;
                const bgmGain = ctxAudio.createGain();
                bgmGain.gain.value = Math.max(0.05, bgmMasterVolume) * 0.4;
                bgmNode.connect(bgmGain);
                bgmGain.connect(destNode);
                if (recordMonitorGain) bgmGain.connect(recordMonitorGain);
                bgmNode.start(nowAudioT);
                activeAudioSources.push(bgmNode);
            }
        }

        // Keep-alive signal at t=0 BEFORE MediaRecorder initialization so Chromium & WebKit register live non-silent audio
        try {
            const keepAliveOsc = ctxAudio.createOscillator();
            const keepAliveGain = ctxAudio.createGain();
            keepAliveOsc.frequency.value = 40;
            keepAliveGain.gain.value = 0.0004;
            keepAliveOsc.connect(keepAliveGain);
            keepAliveGain.connect(destNode);
            if (recordMonitorGain) keepAliveGain.connect(recordMonitorGain);
            keepAliveOsc.start(0);
            activeAudioSources.push(keepAliveOsc);
        } catch (_) {}

        const exportSession = beginExportCanvasSession(quality);
        renderFrameAtTime(0);

        const recordedChunks = [];
        let videoTrack = null;
        try {
            const canvasStream = exportSession.exportCanvas.captureStream(30);
            videoTrack = canvasStream.getVideoTracks()[0] || null;
            const recAudioTracks = destNode ? destNode.stream.getAudioTracks() : [];
            recAudioTracks.forEach((track) => {
                track.enabled = true;
            });
            const combinedStream = new MediaStream([
                ...(videoTrack ? [videoTrack] : []),
                ...recAudioTracks
            ]);

            const mimeTypes = [
                'video/mp4;codecs="avc1.42E01E, mp4a.40.2"',
                'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
                'video/mp4;codecs=avc1,mp4a.40.2',
                'video/mp4',
                'video/webm;codecs=vp8,opus',
                'video/webm;codecs=vp9,opus',
                'video/webm'
            ];
            const supportedMime = mimeTypes.find((m) => global.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';

            if (supportedMime) {
                try {
                    activeRecorder = new MediaRecorder(combinedStream, {
                        mimeType: supportedMime,
                        audioBitsPerSecond: 128_000,
                        videoBitsPerSecond: exportSession.preset.bitrate
                    });
                } catch (recOptsErr) {
                    console.debug('MediaRecorder bitrate options unsupported, falling back to mimeType only:', recOptsErr?.message || recOptsErr);
                    activeRecorder = new MediaRecorder(combinedStream, { mimeType: supportedMime });
                }
            } else {
                activeRecorder = new MediaRecorder(combinedStream);
            }

            activeRecorder.ondataavailable = (e) => {
                if (e.data && e.data.size > 0) recordedChunks.push(e.data);
            };
            activeRecorder.onerror = (ev) => {
                exportSession.release();
                stopPlayback({ resetToZero: true });
                if (onRecordError) onRecordError(ev?.error || new Error('Lỗi ghi video trên trình duyệt.'));
            };
            activeRecorder.onstop = () => {
                exportSession.release();
                renderFrameAtTime(0);
                const type = supportedMime || activeRecorder?.mimeType || 'video/webm';
                const blob = new Blob(recordedChunks, { type });
                if (onRecordComplete && recordedChunks.length > 0) {
                    onRecordComplete(blob, type, recAudioTracks.length > 0 && ctxAudio.state === 'running');
                } else if (onRecordError) {
                    onRecordError(new Error('Không thu được dữ liệu video.'));
                }
            };
            activeRecorder.start(500);
        } catch (recErr) {
            exportSession.release();
            stopPlayback({ resetToZero: true });
            if (onRecordError) onRecordError(recErr);
            return;
        }

        audioStartTime = ctxAudio.currentTime;
        perfStartTime = performance.now();
        if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());

        const tick = () => {
            if (!isPlaying || runId !== playbackRunId) return;
            const current = getCurrentTime();
            if (current >= totalDuration) {
                renderFrameAtTime(totalDuration - 0.01);
                if (videoTrack?.requestFrame) {
                    try {
                        videoTrack.requestFrame();
                    } catch (_) {}
                }
                const rec = activeRecorder;
                isPlaying = false;
                isRecording = false;
                pausedAt = 0;
                playbackOffset = 0;
                stopTimers();
                clearScheduledAudio();
                if (rec && rec.state !== 'inactive') {
                    rec.stop();
                }
                activeRecorder = null;
                if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
                return;
            }
            renderFrameAtTime(current);
            if (videoTrack?.requestFrame) {
                try {
                    videoTrack.requestFrame();
                } catch (_) {}
            }
            if (onRecordProgress && totalDuration > 0) {
                onRecordProgress(Math.min(99, Math.round((current / totalDuration) * 100)));
            }
            rafId = requestAnimationFrame(tick);
        };

        rafId = requestAnimationFrame(tick);

        bgTimerId = setInterval(() => {
            if (!isPlaying || runId !== playbackRunId) return;
            if (document.hidden) {
                const current = getCurrentTime();
                if (current >= totalDuration) {
                    tick();
                } else {
                    renderFrameAtTime(current);
                    if (videoTrack?.requestFrame) {
                        try {
                            videoTrack.requestFrame();
                        } catch (_) {}
                    }
                }
            }
        }, 33);
    }

    async function startPlayback({ startAt = null, bgmStyle = 'upbeat', recordMode = false, onRecordComplete = null, onRecordProgress = null, onRecordError = null } = {}) {
        if (recordMode) {
            startRecordingSync({ bgmStyle, onRecordComplete, onRecordProgress, onRecordError });
            return;
        }
        if (studioScenes.length === 0 || totalDuration <= 0) return;

        stopPlayback({ resetToZero: false });
        const runId = ++playbackRunId;
        currentBgmStyle = bgmStyle;

        const targetStart = startAt !== null ? startAt : pausedAt >= totalDuration - 0.05 ? 0 : pausedAt;
        playbackOffset = Math.max(0, Math.min(totalDuration, targetStart));
        pausedAt = playbackOffset;

        const audioEl = getOrCreatePreviewAudioEl();
        if (audioEl) {
            try {
                // Use synchronous cache hit or single offline mix (up to 5 min) so long videos play via one seamless stream without multi-node WebAudio dropouts
                let wavUrl = getCachedMixedPreviewWavUrl(bgmStyle);
                if (!wavUrl && totalDuration <= 300) {
                    wavUrl = await prepareMixedPreviewWavUrl(bgmStyle);
                    if (runId !== playbackRunId) return;
                }
                if (wavUrl) {
                    useHtmlAudioClock = true;
                    htmlAudioStarted = false;
                    isPlaying = true;
                    isRecording = false;
                    perfStartTime = performance.now();

                    const onHtmlPlaying = () => {
                        if (runId !== playbackRunId) return;
                        htmlAudioStarted = true;
                        perfStartTime = performance.now();
                    };
                    audioEl.addEventListener('playing', onHtmlPlaying, { once: true });

                    if (audioEl.src !== wavUrl) {
                        audioEl.src = wavUrl;
                    }
                    if (audioEl.dataset) audioEl.dataset.kind = 'mixed';
                    audioEl.muted = false;
                    audioEl.volume = 1.0;
                    try {
                        audioEl.currentTime = playbackOffset;
                    } catch (_) {
                        audioEl.addEventListener(
                            'loadedmetadata',
                            () => {
                                try {
                                    audioEl.currentTime = playbackOffset;
                                } catch (_) {}
                            },
                            { once: true }
                        );
                    }

                    const playPromise = audioEl.play();
                    if (playPromise && typeof playPromise.then === 'function') {
                        playPromise
                            .then(() => {
                                if (runId !== playbackRunId) return;
                                htmlAudioStarted = true;
                                isAudioUnlocked = true;
                                if (callbacks.onAudioBlocked) callbacks.onAudioBlocked(false);
                            })
                            .catch(() => {
                                if (runId !== playbackRunId) return;
                                htmlAudioStarted = true;
                                if (callbacks.onAudioBlocked) callbacks.onAudioBlocked(true);
                                if (App.toast) {
                                    App.toast.show('Chạm nút "Chạm để bật âm thanh" trên khung video để nghe!', 'info', { duration: 4500 });
                                }
                            });
                    } else {
                        htmlAudioStarted = true;
                        if (callbacks.onAudioBlocked) callbacks.onAudioBlocked(false);
                    }

                    if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
                    const tickHtml = () => {
                        if (!isPlaying || runId !== playbackRunId) return;
                        const current = getCurrentTime();
                        if (current >= totalDuration || audioEl.ended) {
                            renderFrameAtTime(totalDuration - 0.01);
                            isPlaying = false;
                            pausedAt = 0;
                            playbackOffset = 0;
                            stopTimers();
                            clearScheduledAudio();
                            if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
                            return;
                        }
                        renderFrameAtTime(current);
                        rafId = requestAnimationFrame(tickHtml);
                    };
                    rafId = requestAnimationFrame(tickHtml);
                    return;
                }
            } catch (mixErr) {
                console.warn('HTML Audio mix preview fallback to WebAudio:', mixErr);
                useHtmlAudioClock = false;
            }
        }
        if (runId !== playbackRunId) return;

        let ctxAudio = ensureAudioContext();
        if (ctxAudio.state === 'suspended' || ctxAudio.state === 'interrupted') {
            // Race resume with 120ms cap so playback NEVER freezes indefinitely on hung mobile/OS audio resume
            try {
                await Promise.race([ctxAudio.resume(), new Promise((r) => setTimeout(r, 120))]);
            } catch (resumeErr) {
                console.debug('AudioContext resume error:', resumeErr?.message || resumeErr);
            }
            if (runId !== playbackRunId) return;

            // If interrupted audio context refused to resume, cleanly recreate a fresh one
            if (ctxAudio.state === 'interrupted' || ctxAudio.state === 'closed') {
                try {
                    ctxAudio.close().catch(() => {});
                } catch (_) {}
                audioCtx = null;
                ctxAudio = ensureAudioContext();
            }
        }
        if (runId !== playbackRunId) return;

        const audioBlocked = ctxAudio.state !== 'running';
        if (callbacks.onAudioBlocked) {
            callbacks.onAudioBlocked(audioBlocked);
        }
        if (audioBlocked && App.toast) {
            App.toast.show('Trình duyệt điện thoại cần bạn chạm nút "Chạm để bật âm thanh" trên khung video!', 'info', { duration: 4500 });
        }

        isPlaying = true;
        isRecording = false;
        audioStartTime = ctxAudio.currentTime + 0.05;
        perfStartTime = performance.now() + 50;

        let sceneStart = 0;
        studioScenes.forEach((scene, idx) => {
            const sceneEnd = sceneStart + scene.duration;
            if (scene.audioBuffer && sceneEnd > playbackOffset) {
                const src = ctxAudio.createBufferSource();
                src.buffer = scene.audioBuffer;
                const rate = scene.playbackRate || scene.speechRate || 1.0;
                src.playbackRate.value = rate;
                src.connect(ctxAudio.destination);

                if (playbackOffset <= sceneStart) {
                    const delay = sceneStart - playbackOffset;
                    src.start(audioStartTime + delay);
                } else {
                    const skipAudioSec = (playbackOffset - sceneStart) * rate;
                    if (skipAudioSec < scene.audioBuffer.duration) {
                        src.start(audioStartTime, skipAudioSec);
                    }
                }
                activeAudioSources.push(src);
            }
            collectSceneFoleyEvents(scene, idx).forEach((ev) => {
                const when = sceneStart + ev.offsetSec;
                if (when < playbackOffset || when >= totalDuration - 0.05) return;
                const sfxBuf = getCachedSfxBuffer(ctxAudio, ev.sfx);
                if (!sfxBuf) return;
                const sfxNode = ctxAudio.createBufferSource();
                sfxNode.buffer = sfxBuf;
                const g = ctxAudio.createGain();
                g.gain.value = ev.gain;
                sfxNode.connect(g);
                g.connect(ctxAudio.destination);
                const sfxDelay = Math.max(0, when - playbackOffset);
                sfxNode.start(audioStartTime + sfxDelay);
                activeAudioSources.push(sfxNode);
            });
            sceneStart = sceneEnd;
        });

        const bgmBuffer = bgmStyle === 'custom' && customBgmBuffer ? customBgmBuffer : getCachedBgmBuffer(ctxAudio, bgmStyle, totalDuration);
        if (bgmBuffer && bgmStyle !== 'none') {
            const bgmNode = ctxAudio.createBufferSource();
            bgmNode.buffer = bgmBuffer;
            bgmNode.loop = true;
            const bgmGain = ctxAudio.createGain();
            const hasVoice = studioScenes.some((sc) => Boolean(sc.audioBuffer));
            bgmGain.gain.value = Math.max(0.05, bgmMasterVolume) * (hasVoice ? 0.32 : 0.85);
            bgmNode.connect(bgmGain);
            bgmGain.connect(ctxAudio.destination);
            bgmNode.start(audioStartTime, playbackOffset % bgmBuffer.duration);
            activeAudioSources.push(bgmNode);
        }

        if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());

        const tick = () => {
            if (!isPlaying) return;
            const current = getCurrentTime();
            if (current >= totalDuration) {
                renderFrameAtTime(totalDuration - 0.01);
                isPlaying = false;
                pausedAt = 0;
                playbackOffset = 0;
                stopTimers();
                clearScheduledAudio();
                if (callbacks.onStateChange) callbacks.onStateChange(getPlaybackState());
                return;
            }
            renderFrameAtTime(current);
            rafId = requestAnimationFrame(tick);
        };

        rafId = requestAnimationFrame(tick);
    }

    let previewBgmSource = null;

    function previewBgmSample(style = 'upbeat', durationSec = 3.5) {
        clearScheduledAudio();
        if (style === 'none') return;
        const ctxAudio = unlockAudioSync({ skipHtmlAudio: true });
        const buf = getCachedBgmBuffer(ctxAudio, style, durationSec);
        if (!buf) return;

        const audioEl = getOrCreatePreviewAudioEl();
        if (audioEl && typeof global.Blob !== 'undefined') {
            try {
                const wavBlob = encodeAudioBufferToWavBlob(buf);
                const url = URL.createObjectURL(wavBlob);
                if (audioEl.dataset) audioEl.dataset.kind = 'bgm';
                audioEl.src = url;
                audioEl.muted = false;
                audioEl.volume = 1.0;
                audioEl.onended = () => {
                    try {
                        URL.revokeObjectURL(url);
                    } catch (_) {}
                };
                const p = audioEl.play();
                if (p && typeof p.catch === 'function') {
                    p.catch(() => {});
                }
                return;
            } catch (_) {}
        }

        const src = ctxAudio.createBufferSource();
        src.buffer = buf;
        src.connect(ctxAudio.destination);
        src.start(ctxAudio.currentTime);
        previewBgmSource = src;
    }

    App.mediaEngine = {
        bindCanvasElements,
        ensureAudioContext,
        unlockAudioSync,
        prepareForExportSync,
        prebuildExportAssets,
        canFastExportSync,
        prepareMixedPreviewWavUrl,
        encodeAudioBufferToWavBlob,
        previewBgmSample,
        decodeTtsToAudioBuffer,
        trimAudioSilence,
        pcm16ToAudioBuffer,
        splitAudioBufferIntoBeats,
        findAudioPivotRatio,
        splitCombinedAudioBuffer,
        createSilentBuffer,
        loadImageFromUrl,
        searchWikimediaRealMedia,
        loadRealMediaForScene,
        createIllustratedFallbackCard,
        setAspectRatio,
        getAspectRatioSpec,
        setCustomBgmBuffer,
        setBgmVolume,
        setSubtitleStyle,
        getExportPreset,
        setScenes,
        getScenes,
        getTotalDuration,
        getPlaybackState,
        drawPlaceholderCanvas,
        renderPostImageCard,
        renderYouTubeThumbnail,
        exportFrameAsPngBlob,
        renderFrameAtTime,
        fastExportVideo,
        startRecordingSync,
        startPlayback,
        pausePlayback,
        stopPlayback,
        seekTo
    };
})(window);

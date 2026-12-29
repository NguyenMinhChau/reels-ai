/* ==========================================================================
   Shared Production Pipeline Helpers
   - Unifies 2D Layered AI Scene hydration, multi-voice TTS grouping,
     SRT subtitle generation & CapCut asset bundle export across Studio & Editor
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { cleanNarrationText, alignWordTimingsToWords } = App.utils;

    /**
     * Build standard UTF-8 .SRT subtitles aligned with scene durations and 5-word Reels chunks
     * so creators can import directly into CapCut, Premiere, or TikTok/YouTube Studio.
     */
    function buildSrtFromScenes(scenes = []) {
        if (!Array.isArray(scenes) || scenes.length === 0) return '';
        const lines = [];
        let cursor = 0;
        let idx = 1;

        scenes.forEach((sc) => {
            const dur = Math.max(0.5, Number(sc?.duration) || 2.5);
            const rawText = cleanNarrationText(sc?.text || '');
            const words = rawText.split(/\s+/).filter(Boolean);
            if (words.length === 0) {
                cursor += dur;
                return;
            }
            const chunkSize = 5;
            const rate = Number(sc?.playbackRate || sc?.speechRate || 1.0) || 1.0;
            const alignedWords = typeof alignWordTimingsToWords === 'function'
                ? alignWordTimingsToWords(words, sc?.wordTimings, dur, rate)
                : null;

            const chunks = [];
            for (let i = 0; i < words.length; i += chunkSize) {
                const slice = words.slice(i, i + chunkSize);
                const endIdx = Math.min(words.length - 1, i + slice.length - 1);
                if (alignedWords && alignedWords[i] && alignedWords[endIdx]) {
                    chunks.push({
                        text: slice.join(' '),
                        startOffset: alignedWords[i].startSec,
                        endOffset: Math.max(alignedWords[i].startSec + 0.15, alignedWords[endIdx].endSec)
                    });
                } else {
                    chunks.push({ text: slice.join(' '), startOffset: null, endOffset: null });
                }
            }

            const activeSpan = dur * 0.94;
            const chunkDur = activeSpan / Math.max(1, chunks.length);
            chunks.forEach((ch, cIdx) => {
                const start = cursor + (ch.startOffset !== null ? ch.startOffset : cIdx * chunkDur);
                const end = cursor + (ch.endOffset !== null ? ch.endOffset : Math.max(0.15, (cIdx + 1) * chunkDur - 0.02));
                lines.push(`${idx}\n${formatSrtTime(start)} --> ${formatSrtTime(Math.max(start + 0.12, end))}\n${ch.text}\n`);
                idx++;
            });
            cursor += dur;
        });

        return lines.join('\n');
    }

    /**
     * Hydrate raw SVG/dataUrl specs returned by geminiApi.generateLayeredAiScenes
     * into Image elements & deduplicated composition modes for mediaEngine.
     */
    async function hydrateLayeredAiScenes(beats, layeredSpecs) {
        const count = Array.isArray(beats) ? beats.length : 0;
        const sceneLayeredData = new Array(count).fill(null);
        const missedIndices = [];
        const compPool = ['center-stage', 'split-diagonal', 'closeup-low', 'top-down-orbit', 'comic-panel', 'minimal-panoramic'];
        const usedRecentComps = [];

        const safeLoad = async (url) => {
            if (!url || !App.mediaEngine?.loadImageFromUrl) return null;
            try {
                return await App.mediaEngine.loadImageFromUrl(url);
            } catch (_) {
                return null;
            }
        };

        await Promise.all(
            Array.from({ length: count }, async (_, idx) => {
                const spec = Array.isArray(layeredSpecs) ? layeredSpecs[idx] : null;
                if (!spec || (!spec.bgUrl && !spec.heroUrl)) {
                    missedIndices.push(idx);
                    return;
                }
                const [bgImg, heroImg, stage2Img] = await Promise.all([
                    safeLoad(spec.bgUrl),
                    safeLoad(spec.heroUrl),
                    safeLoad(spec.stage2Url)
                ]);
                if (!bgImg && !heroImg) {
                    missedIndices.push(idx);
                    return;
                }

                let compMode = spec.compositionMode || compPool[idx % compPool.length];
                if (usedRecentComps.includes(compMode)) {
                    const fresh = compPool.find((c) => !usedRecentComps.includes(c));
                    if (fresh) compMode = fresh;
                }
                usedRecentComps.push(compMode);
                if (usedRecentComps.length > 3) usedRecentComps.shift();

                sceneLayeredData[idx] = {
                    bgImg,
                    heroImg,
                    stage2Img,
                    compositionMode: compMode,
                    heroMotion: spec.heroMotion || 'float',
                    stage2Motion: spec.stage2Motion || 'pop-burst',
                    cameraMove: spec.cameraMove || 'zoomIn',
                    particleFx: spec.particleFx || 'none',
                    emphasisWords: spec.emphasisWords || '',
                    isDarkBg: Boolean(spec.isDarkBg),
                    showHost: Boolean(spec.showHost)
                };
            })
        );

        return { sceneLayeredData, missedIndices };
    }

    function formatSrtTime(sec) {
        const safe = Math.max(0, Number(sec) || 0);
        const totalMs = Math.round(safe * 1000);
        const hrs = Math.floor(totalMs / 3600000);
        const mins = Math.floor((totalMs % 3600000) / 60000);
        const secs = Math.floor((totalMs % 60000) / 1000);
        const ms = totalMs % 1000;
        const p2 = (n) => String(n).padStart(2, '0');
        const p3 = (n) => String(n).padStart(3, '0');
        return `${p2(hrs)}:${p2(mins)}:${p2(secs)},${p3(ms)}`;
    }



    function downloadTextFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 3000);
    }

    /**
     * Build a lightweight uncompressed ZIP archive in memory (no CDN dependency)
     * for exporting a CapCut-ready bundle (.srt + .wav + manifest.json + prompt list).
     */
    function createZipBlob(files = []) {
        const encoder = new TextEncoder();
        const crcTable = (() => {
            const t = new Uint32Array(256);
            for (let n = 0; n < 256; n++) {
                let c = n;
                for (let k = 0; k < 8; k++) {
                    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
                }
                t[n] = c >>> 0;
            }
            return t;
        })();

        const crc32 = (bytes) => {
            let c = 0xffffffff;
            for (let i = 0; i < bytes.length; i++) {
                c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
            }
            return (c ^ 0xffffffff) >>> 0;
        };

        const localParts = [];
        const centralParts = [];
        let offset = 0;

        files.forEach((f) => {
            const nameBytes = encoder.encode(String(f.name || 'file.txt'));
            const dataBytes = f.bytes instanceof Uint8Array
                ? f.bytes
                : encoder.encode(String(f.content || ''));
            const crc = crc32(dataBytes);

            const localHeader = new ArrayBuffer(30 + nameBytes.length);
            const lv = new DataView(localHeader);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
            lv.setUint16(8, 0, true); // store (no compression)
            lv.setUint16(10, 0, true);
            lv.setUint16(12, 0, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, dataBytes.length, true);
            lv.setUint32(22, dataBytes.length, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);
            new Uint8Array(localHeader, 30).set(nameBytes);

            localParts.push(new Uint8Array(localHeader), dataBytes);

            const centralHeader = new ArrayBuffer(46 + nameBytes.length);
            const cv = new DataView(centralHeader);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, 0, true);
            cv.setUint16(14, 0, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, dataBytes.length, true);
            cv.setUint32(24, dataBytes.length, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true);
            cv.setUint16(34, 0, true);
            cv.setUint16(36, 0, true);
            cv.setUint32(38, 0, true);
            cv.setUint32(42, offset, true);
            new Uint8Array(centralHeader, 46).set(nameBytes);
            centralParts.push(new Uint8Array(centralHeader));

            offset += 30 + nameBytes.length + dataBytes.length;
        });

        const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
        const eocd = new ArrayBuffer(22);
        const ev = new DataView(eocd);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, files.length, true);
        ev.setUint16(10, files.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, offset, true);
        ev.setUint16(20, 0, true);

        return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: 'application/zip' });
    }

    App.productionPipeline = {
        hydrateLayeredAiScenes,
        buildSrtFromScenes,
        downloadTextFile,
        createZipBlob
    };
})(window);

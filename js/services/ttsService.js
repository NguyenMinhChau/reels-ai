/* ==========================================================================
   Unified Multi-Voice TTS Service (Voicebox Local Open-Source + Gemini TTS)
   - Supports per-scene voice roles (Narrator / Cat Mascot / Male / Female)
   - Parses optional dialogue tags like "[Mèo]: ..." or "[Nữ]: ..."
   - Supports custom uploaded .WAV/.MP3 audio per scene
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { hashString, sleep, sanitizeHttpUrl } = App.utils;

    const ROLE_ALIASES = {
        'dẫn': 'narrator',
        'dan': 'narrator',
        'narrator': 'narrator',
        'mc': 'narrator',
        'mèo': 'cat',
        'meo': 'cat',
        'cat': 'cat',
        'nhân vật': 'cat',
        'nhan vat': 'cat',
        'nam': 'male',
        'male': 'male',
        'sếp': 'male',
        'anh': 'male',
        'nữ': 'female',
        'nu': 'female',
        'female': 'female',
        'chị': 'female',
        'em': 'female'
    };

    const audioCache = new Map();
    let discoveredVoiceboxProfiles = [];

    function getVoiceboxBaseUrl(urlOverride = '') {
        const fallback = App.CONFIG?.VOICEBOX_DEFAULT_URL || 'http://127.0.0.1:17493';
        const raw =
            urlOverride ||
            App.store?.getState?.().voiceboxUrl ||
            fallback;
        return typeof sanitizeHttpUrl === 'function'
            ? sanitizeHttpUrl(raw, fallback)
            : String(raw || fallback).trim().replace(/\/+$/, '') || fallback;
    }

    async function fetchVoiceboxWithTimeout(url, options = {}, timeoutMs = 15000, externalSignal = null) {
        const ctrl = new AbortController();
        let timedOut = false;
        const onAbort = () => ctrl.abort();
        if (externalSignal) {
            if (externalSignal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            externalSignal.addEventListener('abort', onAbort, { once: true });
        }
        const timer = setTimeout(() => {
            timedOut = true;
            ctrl.abort();
        }, timeoutMs);
        try {
            return await fetch(url, { ...options, signal: ctrl.signal });
        } catch (err) {
            if (timedOut && (!externalSignal || !externalSignal.aborted)) {
                throw new Error('Voicebox local phản hồi quá lâu (timeout).');
            }
            throw err;
        } finally {
            clearTimeout(timer);
            if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
        }
    }

    function isLoopbackHttpOrigin() {
        const proto = global.location?.protocol || '';
        const host = global.location?.hostname || '';
        return (proto === 'http:' || proto === 'https:') && (host === '127.0.0.1' || host === 'localhost');
    }

    function getStudioBridgeBase() {
        return String(App.store?.getState?.().studioBridgeUrl || '').trim().replace(/\/+$/, '');
    }

    function mergeBridgeHeaders(extra = {}) {
        const token = String(App.store?.getState?.().studioBridgeToken || '').trim();
        return token ? { ...extra, 'x-studio-token': token } : { ...extra };
    }

    async function fetchVoiceboxWithFallback(base, endpoint, options = {}, timeoutMs = 15000, externalSignal = null) {
        const isLocalLoopback = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(base);
        const bridgeBase = getStudioBridgeBase();
        if ((isLoopbackHttpOrigin() || Boolean(bridgeBase)) && isLocalLoopback) {
            const headers = mergeBridgeHeaders(options.headers || {});
            return await fetchVoiceboxWithTimeout(`${bridgeBase}/api/voicebox${endpoint}`, { ...options, headers }, timeoutMs, externalSignal);
        }
        return await fetchVoiceboxWithTimeout(`${base}${endpoint}`, options, timeoutMs, externalSignal);
    }

    async function fetchViLocalAudio({ text, role = 'narrator', audioCtx, signal }) {
        const clean = String(text || '').trim();
        if (!clean) return null;
        const bridgeBase = getStudioBridgeBase();
        const voice = role === 'male' || role === 'cat' ? 'vi-VN-NamMinhNeural' : 'vi-VN-HoaiMyNeural';
        const cacheKey = `vi-local-wb:${voice}:${hashString(clean)}`;
        const decodeCachedRecord = async (rec) => {
            if (!rec) return null;
            if (rec instanceof ArrayBuffer) {
                const audioBuffer = await decodeEncodedAudio(rec, audioCtx);
                return audioBuffer ? { audioBuffer, wordTimings: [] } : null;
            }
            if (rec?.buffer && rec.buffer.byteLength > 64) {
                const audioBuffer = await decodeEncodedAudio(rec.buffer, audioCtx);
                return audioBuffer
                    ? { audioBuffer, wordTimings: Array.isArray(rec.wordTimings) ? rec.wordTimings : [] }
                    : null;
            }
            return null;
        };

        if (audioCache.has(cacheKey)) {
            const hit = await decodeCachedRecord(audioCache.get(cacheKey));
            if (hit) return hit;
        }
        const idbRaw = await App.idbCache?.get?.(cacheKey).catch(() => null);
        if (idbRaw) {
            const hit = await decodeCachedRecord(idbRaw);
            if (hit) {
                audioCache.set(cacheKey, idbRaw);
                return hit;
            }
        }

        // On deployed hosts (e.g. Vercel), use same-origin serverless /api/local/vi-tts first;
        // fall back to Remote Bridge only if same-origin returns 404/405/5xx.
        const candidates = isLoopbackHttpOrigin()
            ? [{ url: '/api/local/vi-tts', headers: { 'Content-Type': 'application/json' } }]
            : [
                  { url: '/api/local/vi-tts', headers: { 'Content-Type': 'application/json' } },
                  ...(bridgeBase
                      ? [{ url: `${bridgeBase}/api/local/vi-tts`, headers: mergeBridgeHeaders({ 'Content-Type': 'application/json' }) }]
                      : [])
              ];

        let res = null;
        let lastNetErr = null;
        for (const cand of candidates) {
            try {
                const attempt = await fetchVoiceboxWithTimeout(
                    cand.url,
                    {
                        method: 'POST',
                        headers: cand.headers,
                        body: JSON.stringify({ text: clean, voice, format: 'json' })
                    },
                    30000,
                    signal
                );
                if (attempt.ok) {
                    res = attempt;
                    break;
                }
                res = attempt;
            } catch (e) {
                if (e?.name === 'AbortError') throw e;
                lastNetErr = e;
            }
        }
        if (!res) {
            throw lastNetErr || new Error('Không gọi được Tiếng Việt Local TTS.');
        }
        if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            throw new Error(errJson?.error || `Tiếng Việt Local HTTP ${res.status}`);
        }
        const ctype = String(res.headers?.get?.('content-type') || '').toLowerCase();
        let arrBuf = null;
        let wordTimings = [];
        if (ctype.includes('application/json')) {
            const payload = await res.json();
            const b64 = String(payload?.audioBase64 || '').trim();
            if (!b64) throw new Error('Tiếng Việt Local trả về audio rỗng.');
            arrBuf = App.utils?.base64ToArrayBuffer
                ? App.utils.base64ToArrayBuffer(b64)
                : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
            wordTimings = Array.isArray(payload?.wordTimings) ? payload.wordTimings : [];
        } else {
            arrBuf = await res.arrayBuffer();
        }
        if (!arrBuf || arrBuf.byteLength < 64) {
            throw new Error('Tiếng Việt Local trả về audio rỗng.');
        }
        const cacheRec = { buffer: arrBuf, wordTimings };
        audioCache.set(cacheKey, cacheRec);
        App.idbCache?.set?.(cacheKey, cacheRec).catch(() => {});
        const audioBuffer = await decodeEncodedAudio(arrBuf, audioCtx);
        return audioBuffer ? { audioBuffer, wordTimings } : null;
    }

    function buildVoiceboxOfflineError(base) {
        return new Error(
            `Voicebox chưa chạy tại ${base}. Hãy mở app Voicebox (cổng 17493) trước khi tải profile, hoặc dùng Gemini TTS / upload file .WAV/.MP3.`
        );
    }

    async function fetchVoiceboxProfiles(urlOverride = '', { signal = null } = {}) {
        const base = getVoiceboxBaseUrl(urlOverride);
        try {
            let res = await fetchVoiceboxWithFallback(base, '/v1/audio/voices', { method: 'GET' }, 10000, signal);
            if (res.status === 404) {
                res = await fetchVoiceboxWithFallback(base, '/profiles', { method: 'GET' }, 10000, signal);
            }
            if (res.status === 502 || res.status === 503 || res.status === 504) {
                throw buildVoiceboxOfflineError(base);
            }
            if (!res.ok) {
                throw new Error(`Voicebox HTTP ${res.status} (${base}/v1/audio/voices)`);
            }
            const data = await res.json();
            const list = Array.isArray(data)
                ? data
                : Array.isArray(data?.data)
                    ? data.data
                    : Array.isArray(data?.profiles)
                        ? data.profiles
                        : [];
            discoveredVoiceboxProfiles = list
                .filter((p) => p && (p.id || p.profile_id || p.name))
                .map((p) => ({
                    id: String(p.id || p.profile_id || p.name),
                    name: String(p.name || p.label || p.id || p.profile_id),
                    language: p.language || ''
                }));
            return discoveredVoiceboxProfiles;
        } catch (err) {
            const msg = /Failed to fetch|NetworkError|Load failed/i.test(err?.message || '')
                ? `Không kết nối được Voicebox tại ${base} (hãy mở app Voicebox local hoặc bật CORS). Bạn vẫn có thể tải file .WAV/.MP3 từ Voicebox lên từng cảnh.`
                : err.message;
            throw new Error(msg);
        }
    }

    async function fetchVoiceboxAudio({ text, profileId, baseUrl, audioCtx, signal }) {
        const clean = String(text || '').trim();
        if (!clean) return null;
        const base = getVoiceboxBaseUrl(baseUrl);
        const pid = String(profileId || 'default').trim();
        const cacheKey = `voicebox:${base}:${pid}:${hashString(clean)}`;

        if (audioCache.has(cacheKey)) {
            return decodeEncodedAudio(audioCache.get(cacheKey), audioCtx);
        }
        const idbRaw = await App.idbCache?.get?.(cacheKey).catch(() => null);
        if (idbRaw && idbRaw.byteLength > 64) {
            audioCache.set(cacheKey, idbRaw);
            return decodeEncodedAudio(idbRaw, audioCtx);
        }

        const tryPost = async (endpoint, bodyObj) => {
            const res = await fetchVoiceboxWithFallback(
                base,
                endpoint,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyObj)
                },
                90000,
                signal
            );
            return res;
        };

        let res;
        try {
            const targetVoice = pid === 'default' ? 'kokoro:af_heart' : pid;
            const speechPayload = {
                model: 'tts-1',
                input: clean,
                voice: targetVoice,
                response_format: 'wav'
            };
            // OpenAI-compatible route returns raw WAV audio bytes directly (supports profiles & preset voices)
            res = await tryPost('/v1/audio/speech', speechPayload);
            if (!res.ok && res.status === 400 && targetVoice.startsWith('kokoro:')) {
                const errProbe = await res.clone().json().catch(() => null);
                if (errProbe?.error?.code === 'model_not_downloaded') {
                    await fetchVoiceboxWithFallback(
                        base,
                        '/models/load',
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ model_name: 'kokoro' })
                        },
                        180000,
                        signal
                    ).catch(() => null);
                    res = await tryPost('/v1/audio/speech', speechPayload);
                }
            }
            if (res.status === 404 || res.status === 405) {
                res = await tryPost('/generate', { profile_id: pid, text: clean });
            }
        } catch (netErr) {
            if (netErr.name === 'AbortError') throw netErr;
            throw new Error(
                `Không kết nối được Voicebox API tại ${base} (kiểm tra Voicebox đã chạy & bật CORS, hoặc upload file .WAV trực tiếp từ Voicebox).`
            );
        }

        if (!res.ok) {
            if (res.status === 502 || res.status === 503 || res.status === 504) {
                const err = buildVoiceboxOfflineError(base);
                err.status = res.status;
                throw err;
            }
            let msg = `Voicebox HTTP ${res.status}`;
            try {
                const errJson = await res.json();
                msg = errJson?.detail || (typeof errJson?.error === 'string' ? errJson.error : errJson?.error?.message) || msg;
            } catch (errParse) {
                console.debug('Voicebox error response was not JSON:', errParse?.message || errParse);
            }
            const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
            err.status = res.status;
            throw err;
        }

        const arrBuf = await res.arrayBuffer();
        if (!arrBuf || arrBuf.byteLength < 64) {
            throw new Error('Voicebox trả về file âm thanh rỗng.');
        }
        if (audioCache.size > 80) {
            const firstKey = audioCache.keys().next().value;
            audioCache.delete(firstKey);
        }
        const copy = arrBuf.slice(0);
        audioCache.set(cacheKey, copy);
        App.idbCache?.set?.(cacheKey, copy).catch(() => {});
        return decodeEncodedAudio(arrBuf, audioCtx);
    }

    function parseDialogueRoleTag(rawText) {
        const text = String(rawText || '').trim();
        const m = text.match(/^\[([^\]]{1,24})\]\s*[:\-–]?\s*(.+)$/);
        if (!m) return { role: null, spokenText: text };
        const rawTag = m[1].trim().toLowerCase();
        const role = ROLE_ALIASES[rawTag] || null;
        return {
            role,
            spokenText: role ? m[2].trim() : text
        };
    }

    function resolveVoiceForRole(role, defaultVoice) {
        const brandMap = App.brandKit?.getActiveProfile?.()?.voiceMap || {};
        if (role && role !== 'auto' && brandMap[role]) {
            return brandMap[role];
        }
        return defaultVoice || brandMap.narrator || 'Aoede';
    }

    async function decodeEncodedAudio(arrayBuf, audioCtx) {
        if (!arrayBuf || arrayBuf.byteLength < 64 || !audioCtx) return null;
        try {
            const decoded = await audioCtx.decodeAudioData(arrayBuf.slice(0));
            return App.mediaEngine?.trimAudioSilence
                ? App.mediaEngine.trimAudioSilence(decoded, audioCtx)
                : decoded;
        } catch (_) {
            return null;
        }
    }

    /**
     * Synthesize an array of beats with per-beat role/voice overrides.
     * Groups consecutive beats sharing the same (provider, voiceId) into unified TTS calls.
     */
    async function synthesizeMultiVoiceBeats({
        beats = [],
        ttsEngine = 'tts-lite',
        defaultVoice = 'Aoede',
        audioCtx,
        onProgress = null,
        signal = null
    } = {}) {
        const total = beats.length;
        const buffers = new Array(total).fill(null);
        const wordTimings = new Array(total).fill(null);
        const hasReal = new Array(total).fill(false);
        const spokenTexts = new Array(total).fill('');
        let lastError = '';

        const useVoicebox = ttsEngine === 'voicebox';
        const useViLocal = ttsEngine === 'vi-local';
        const effectiveEngine = useVoicebox ? 'voicebox' : useViLocal ? 'vi-local' : ttsEngine;
        const restModel = effectiveEngine === 'tts-pro' ? App.CONFIG.MODELS.TTS_PRO : App.CONFIG.MODELS.TTS;
        const liveModel = App.CONFIG.MODELS.LIVE_4 || 'gemini-4-live';
        const isLive = effectiveEngine === 'live-4' || effectiveEngine === 'live-3.8' || effectiveEngine === 'live-3-flash';

        // Pre-populate any custom uploaded Voicebox/user audio buffers directly per scene
        const pendingIndices = [];
        beats.forEach((b, idx) => {
            const customBuf = typeof b === 'object' ? b?.customAudioBuffer : null;
            if (customBuf && customBuf.duration > 0.1) {
                buffers[idx] = customBuf;
                hasReal[idx] = true;
            } else {
                pendingIndices.push(idx);
            }
        });

        // Resolve per-beat voice & strip optional [Role]: prefix
        const resolved = beats.map((b, idx) => {
            const raw = typeof b === 'string' ? b : (b?.text || '');
            const explicitRole = typeof b === 'object' ? (b?.voiceRole || 'auto') : 'auto';
            const parsed = parseDialogueRoleTag(raw);
            const finalRole = explicitRole !== 'auto' ? explicitRole : parsed.role;
            const voiceId = useVoicebox
                ? String(defaultVoice || '').trim() || 'default'
                : resolveVoiceForRole(finalRole, defaultVoice);
            spokenTexts[idx] = parsed.spokenText || raw;
            return {
                text: parsed.spokenText || raw,
                role: finalRole || 'narrator',
                voiceId
            };
        });

        if (pendingIndices.length === 0) {
            return {
                buffers,
                wordTimings,
                hasReal,
                spokenTexts,
                isSingleVoiceStream: true,
                errorReason: ''
            };
        }

        if (useViLocal) {
            for (let k = 0; k < pendingIndices.length; k++) {
                if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
                const idx = pendingIndices[k];
                try {
                    const res = await fetchViLocalAudio({
                        text: resolved[idx].text,
                        role: resolved[idx].role,
                        audioCtx,
                        signal
                    });
                    const buf = res?.audioBuffer || (res instanceof AudioBuffer ? res : null);
                    if (buf) {
                        buffers[idx] = buf;
                        wordTimings[idx] = Array.isArray(res?.wordTimings) ? res.wordTimings : null;
                        hasReal[idx] = true;
                    }
                } catch (viErr) {
                    if (viErr?.name === 'AbortError') throw viErr;
                    lastError = viErr?.message || 'Lỗi Tiếng Việt Local (Edge TTS).';
                }
                if (onProgress) onProgress(k + 1, pendingIndices.length);
            }
            return { buffers, wordTimings, hasReal, spokenTexts, errorReason: lastError };
        }

        // Native Gemini 3.8 Multi-Speaker TTS fast path when multiple roles share REST TTS
        const uniqueVoices = new Set(pendingIndices.map((i) => resolved[i].voiceId));
        const hasAuth = Boolean(App.geminiApi?.hasGeminiAuth?.() || App.store?.getState?.().apiKey?.trim() || App.store?.getState?.().proxyUrl?.trim());
        const totalChars = pendingIndices.reduce((s, i) => s + resolved[i].text.length, 0);
        if (
            !useVoicebox &&
            !useViLocal &&
            !isLive &&
            hasAuth &&
            uniqueVoices.size >= 2 &&
            uniqueVoices.size <= 4 &&
            pendingIndices.length <= 12 &&
            totalChars <= 1700 &&
            typeof App.geminiApi?.fetchMultiSpeakerTtsPcm === 'function'
        ) {
            try {
                if (onProgress) onProgress(1, 1, 'Multi-Speaker');
                const speakerMap = new Map();
                const turns = pendingIndices.map((i) => {
                    const item = resolved[i];
                    const spkKey = item.role || item.voiceId;
                    if (!speakerMap.has(spkKey)) {
                        speakerMap.set(spkKey, { speaker: spkKey, voice: item.voiceId });
                    }
                    const styleHint =
                        spkKey === 'cat'
                            ? 'playful, witty, expressive'
                            : spkKey === 'male'
                                ? 'confident, conversational'
                                : spkKey === 'female'
                                    ? 'warm, clear, engaging'
                                    : 'clear, natural storytelling';
                    return { text: item.text, speaker: spkKey, style: styleHint };
                });
                const msRes = await App.geminiApi.fetchMultiSpeakerTtsPcm({
                    turns,
                    speakers: Array.from(speakerMap.values()),
                    ttsModel: restModel,
                    signal
                });
                if (msRes?.buffer) {
                    const rateMatch = String(msRes.mimeType || '').match(/rate=(\d+)/i);
                    const sr = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                    const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(msRes.buffer, audioCtx, sr || 24000);
                    if (decoded && decoded.duration >= Math.max(0.4, pendingIndices.length * 0.2)) {
                        const segs = App.mediaEngine.splitAudioBufferIntoBeats(
                            decoded,
                            turns.map((t) => t.text),
                            audioCtx
                        );
                        segs.forEach((segBuf, k) => {
                            const idx = pendingIndices[k];
                            if (idx !== undefined && segBuf) {
                                buffers[idx] = segBuf;
                                hasReal[idx] = true;
                            }
                        });
                        if (pendingIndices.every((idx) => hasReal[idx])) {
                            return {
                                buffers,
                                hasReal,
                                spokenTexts,
                                isSingleVoiceStream: true,
                                errorReason: ''
                            };
                        }
                    }
                }
            } catch (msErr) {
                if (msErr.name === 'AbortError') throw msErr;
                lastError = msErr.message || lastError;
            }
        }

        // Build contiguous runs ONLY across beats that still need synthesis
        const remainingIndices = pendingIndices.filter((i) => !hasReal[i]);
        const runs = [];
        for (const i of remainingIndices) {
            const item = resolved[i];
            const prev = runs[runs.length - 1];
            if (prev && prev.voiceId === item.voiceId && prev.indices[prev.indices.length - 1] === i - 1) {
                prev.indices.push(i);
                prev.texts.push(item.text);
            } else {
                runs.push({ voiceId: item.voiceId, indices: [i], texts: [item.text] });
            }
        }

        for (let r = 0; r < runs.length; r++) {
            if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const run = runs[r];
            if (onProgress) onProgress(r + 1, runs.length, run.voiceId);

            if (useVoicebox) {
                for (let k = 0; k < run.indices.length; k++) {
                    if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
                    const idx = run.indices[k];
                    try {
                        const buf = await fetchVoiceboxAudio({
                            text: run.texts[k],
                            profileId: run.voiceId,
                            audioCtx,
                            signal
                        });
                        if (buf) {
                            buffers[idx] = buf;
                            hasReal[idx] = true;
                        }
                    } catch (vbErr) {
                        if (vbErr.name === 'AbortError') throw vbErr;
                        lastError = vbErr.message || 'Lỗi Voicebox Local TTS';
                    }
                }
                continue;
            }

            if (isLive && typeof App.geminiApi?.fetchBatchLiveTtsPcm === 'function') {
                try {
                    const liveRes = await App.geminiApi.fetchBatchLiveTtsPcm({
                        texts: run.texts,
                        voiceName: run.voiceId,
                        model: liveModel,
                        signal
                    });
                    for (let k = 0; k < run.indices.length; k++) {
                        const idx = run.indices[k];
                        const rawBuf = liveRes?.buffers?.[k];
                        if (rawBuf) {
                            const mime = liveRes.mimeTypes?.[k] || 'audio/pcm;rate=24000';
                            const rateMatch = String(mime).match(/rate=(\d+)/i);
                            const sr = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                            const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(rawBuf, audioCtx, sr || 24000);
                            if (decoded && decoded.duration >= 0.3) {
                                buffers[idx] = decoded;
                                hasReal[idx] = true;
                            }
                        }
                    }
                    if (liveRes?.errorReason) lastError = liveRes.errorReason;
                } catch (liveErr) {
                    if (liveErr.name === 'AbortError') throw liveErr;
                    lastError = liveErr.message || 'Live TTS error';
                }
                // Automatic REST TTS fallback if Live WebSocket dropped or rejected
                const missingInRun = run.indices.filter((idx) => !hasReal[idx]);
                if (missingInRun.length > 0 && typeof App.geminiApi?.fetchSceneTtsPcm === 'function') {
                    for (let k = 0; k < missingInRun.length; k++) {
                        if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
                        const idx = missingInRun[k];
                        const res = await App.geminiApi.fetchSceneTtsPcm({
                            text: resolved[idx].text,
                            voiceName: run.voiceId,
                            ttsModel: restModel,
                            signal
                        });
                        if (res?.buffer) {
                            const rateMatch = String(res.mimeType || '').match(/rate=(\d+)/i);
                            const sr = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                            const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(res.buffer, audioCtx, sr || 24000);
                            if (decoded) {
                                buffers[idx] = decoded;
                                hasReal[idx] = true;
                            }
                        } else if (res?.errorReason && !lastError) {
                            lastError = res.errorReason;
                        }
                    }
                }
            } else if (run.texts.length <= 12 && typeof App.geminiApi?.fetchSceneTtsPcm === 'function') {
                // Exact per-scene synthesis keeps every scene's voice duration 100% locked to its visual & subtitle!
                for (let k = 0; k < run.indices.length; k++) {
                    if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
                    if (k > 0) await sleep(280, signal);
                    const idx = run.indices[k];
                    const res = await App.geminiApi.fetchSceneTtsPcm({
                        text: run.texts[k],
                        voiceName: run.voiceId,
                        ttsModel: restModel,
                        signal
                    });
                    if (res?.buffer) {
                        const rateMatch = String(res.mimeType || '').match(/rate=(\d+)/i);
                        const sr = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                        const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(res.buffer, audioCtx, sr || 24000);
                        if (decoded) {
                            buffers[idx] = decoded;
                            hasReal[idx] = true;
                        }
                    } else if (res?.errorReason && !lastError) {
                        lastError = res.errorReason;
                    }
                }
            } else if (typeof App.geminiApi?.fetchCombinedTtsChunks === 'function') {
                const chunked = await App.geminiApi.fetchCombinedTtsChunks({
                    texts: run.texts,
                    voiceName: run.voiceId,
                    ttsModel: restModel,
                    signal
                });
                for (const ch of chunked.chunks || []) {
                    if (!ch.buffer) continue;
                    const rateMatch = String(ch.mimeType || '').match(/rate=(\d+)/i);
                    const sr = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                    const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(ch.buffer, audioCtx, sr || 24000);
                    if (decoded && decoded.duration >= Math.max(0.35, ch.texts.length * 0.18)) {
                        const segs = App.mediaEngine.splitAudioBufferIntoBeats(decoded, ch.texts, audioCtx);
                        segs.forEach((segBuf, k) => {
                            const idx = run.indices[ch.startIdx + k];
                            if (idx !== undefined && segBuf) {
                                buffers[idx] = segBuf;
                                hasReal[idx] = true;
                            }
                        });
                    }
                }
                if (chunked?.errorReason) lastError = chunked.errorReason;
            }
        }

        // Fill any missing beats via single REST fallback (only for Gemini, never overwrite Voicebox mode silently)
        if (!useVoicebox) {
            const hasCloudAuth = Boolean(App.geminiApi?.hasGeminiAuth?.() || App.store?.getState?.().apiKey?.trim() || App.store?.getState?.().proxyUrl?.trim());
            for (let i = 0; i < total; i++) {
                if (hasReal[i] || !hasCloudAuth) continue;
                try {
                    const res = await App.geminiApi.fetchSceneTtsPcm({
                        text: resolved[i].text,
                        voiceName: resolveVoiceForRole(resolved[i].role, defaultVoice),
                        ttsModel: restModel,
                        signal
                    });
                    if (res?.buffer) {
                        const rateMatch = String(res.mimeType || '').match(/rate=(\d+)/i);
                        const sr = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                        const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(res.buffer, audioCtx, sr || 24000);
                        if (decoded) {
                            buffers[i] = decoded;
                            hasReal[i] = true;
                        }
                    } else if (res?.errorReason && !lastError) {
                        lastError = res.errorReason;
                    }
                } catch (e) {
                    if (e.name === 'AbortError') throw e;
                }
            }
        }

        return {
            buffers,
            wordTimings,
            hasReal,
            spokenTexts,
            isSingleVoiceStream: runs.length === 1,
            errorReason: lastError
        };
    }

    function clearCache() {
        audioCache.clear();
    }

    App.ttsService = {
        parseDialogueRoleTag,
        resolveVoiceForRole,
        fetchVoiceboxProfiles,
        fetchVoiceboxAudio,
        synthesizeMultiVoiceBeats,
        clearCache
    };
})(window);

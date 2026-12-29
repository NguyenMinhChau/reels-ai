/* ==========================================================================
   Gemini API Service
   - Zero-spam concurrency queue & request spacing
   - In-flight deduplication & bounded LRU cache
   - Smart retry (never retries 4xx auth/bad-request errors)
   - Full AbortSignal cancellation support
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { GEMINI_BASE_URL, GEMINI_INTERACTIONS_URL, GEMINI_LIVE_WS_URL, OPENAI_CHAT_URL, MODELS, API_POLICY } = App.CONFIG;
    const { hashString, base64ToArrayBuffer, sleep } = App.utils;

    class ApiError extends Error {
        constructor(code, message, status = 0) {
            super(message);
            this.name = 'ApiError';
            this.code = code;
            this.status = status;
        }
    }

    // Bounded LRU Cache
    class LRUCache {
        constructor(limit = 40) {
            this.limit = limit;
            this.map = new Map();
        }
        get(key) {
            if (!this.map.has(key)) return undefined;
            const val = this.map.get(key);
            this.map.delete(key);
            this.map.set(key, val);
            return val;
        }
        set(key, val) {
            if (this.map.has(key)) this.map.delete(key);
            this.map.set(key, val);
            if (this.map.size > this.limit) {
                const firstKey = this.map.keys().next().value;
                this.map.delete(firstKey);
            }
        }
        has(key) {
            return this.map.has(key);
        }
        clear() {
            this.map.clear();
        }
    }

    const caches = {
        prompts: new LRUCache(API_POLICY.MAX_CACHE_ENTRIES),
        ttsPcm: new LRUCache(API_POLICY.MAX_CACHE_ENTRIES),
        images: new LRUCache(API_POLICY.MAX_CACHE_ENTRIES),
        modelsByKey: new Map()
    };

    const RECENT_HISTORY_KEY = 'reels_ai_seen_topics_v2';
    const MAX_SEEN_TOPICS = 150;
    let creativeCounter = 0;
    let rssRotationCursor = 0;

    function normalizeTopicSignature(text) {
        return String(text || '')
            .toLowerCase()
            .replace(/^https?:\/\/(?:www\.)?/i, '')
            .replace(/[\[\]"'.,!?:;()\-–—]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 110);
    }

    function loadRecentCreativeItems() {
        try {
            const raw = global.localStorage?.getItem(RECENT_HISTORY_KEY) || global.sessionStorage?.getItem(RECENT_HISTORY_KEY);
            const arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr.filter(Boolean).slice(0, MAX_SEEN_TOPICS) : [];
        } catch (_) {
            return [];
        }
    }

    function isTopicSeen(title, url = '') {
        const recent = loadRecentCreativeItems();
        if (recent.length === 0) return false;
        const tSig = normalizeTopicSignature(title);
        const uSig = normalizeTopicSignature(url);
        return recent.some((entry) => {
            const eSig = normalizeTopicSignature(entry);
            if (!eSig) return false;
            return (tSig && (eSig === tSig || (tSig.length >= 16 && (eSig.includes(tSig) || tSig.includes(eSig))))) || (uSig && eSig === uSig);
        });
    }

    function recordCreativeItems(items = []) {
        try {
            const current = loadRecentCreativeItems();
            const incoming = (Array.isArray(items) ? items : [items])
                .map((x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 140))
                .filter(Boolean);
            const seenNorm = new Set();
            const merged = [];
            [...incoming, ...current].forEach((item) => {
                const sig = normalizeTopicSignature(item);
                if (sig && !seenNorm.has(sig)) {
                    seenNorm.add(sig);
                    merged.push(item);
                }
            });
            const capped = merged.slice(0, MAX_SEEN_TOPICS);
            const payloadStr = JSON.stringify(capped);
            global.localStorage?.setItem(RECENT_HISTORY_KEY, payloadStr);
            global.sessionStorage?.setItem(RECENT_HISTORY_KEY, payloadStr);
        } catch (storageErr) {
            console.debug('Could not persist recent creative topics:', storageErr?.message || storageErr);
        }
    }

    function createCreativeToken() {
        creativeCounter = (creativeCounter + 1) % 100000;
        const rnd = Math.floor(Math.random() * 0xffffff).toString(36);
        return `${Date.now().toString(36)}-${creativeCounter}-${rnd}`;
    }

    function buildAntiRepeatClause(extraAvoid = []) {
        const recent = [...new Set([...(Array.isArray(extraAvoid) ? extraAvoid : []), ...loadRecentCreativeItems()])]
            .map((x) => String(x || '').trim())
            .filter((x) => x && !/^https?:\/\//i.test(x))
            .slice(0, 32);
        if (recent.length === 0) return '';
        return `\nQUY TẮC CHỐNG TRÙNG LẶP TUYỆT ĐỐI: Tuyệt đối KHÔNG lặp lại hoặc na ná các chủ đề, tin tức, tiêu đề đã xuất hiện trước đó: [${recent.join(' | ')}]. Phải tìm câu chuyện, sự kiện hoặc góc nhìn HOÀN TOÀN MỚI.`;
    }

    const inFlight = new Map();
    const cooldowns = new Map();
    const exhaustedModels = new Set();
    const rateLimitedUntil = new Map();
    let lastActiveTextModel = '';

    function markModelRateLimited(modelName, durationMs = 62000) {
        if (modelName) rateLimitedUntil.set(modelName, Date.now() + durationMs);
    }

    function isModelCoolingDown(modelName) {
        const until = rateLimitedUntil.get(modelName) || 0;
        if (!until) return false;
        if (Date.now() >= until) {
            rateLimitedUntil.delete(modelName);
            return false;
        }
        return true;
    }

    // Concurrency Queue to avoid blasting 10+ simultaneous API calls
    let activeCount = 0;
    let lastDispatchAt = 0;
    const waitQueue = [];

    function scheduleTask(taskFn, signal) {
        return new Promise((resolve, reject) => {
            if (signal && signal.aborted) {
                reject(new DOMException('Aborted', 'AbortError'));
                return;
            }
            waitQueue.push({ taskFn, signal, resolve, reject });
            drainQueue();
        });
    }

    function drainQueue() {
        if (activeCount >= API_POLICY.MAX_CONCURRENT_REQUESTS || waitQueue.length === 0) return;

        const next = waitQueue.shift();
        if (next.signal && next.signal.aborted) {
            next.reject(new DOMException('Aborted', 'AbortError'));
            drainQueue();
            return;
        }

        const now = Date.now();
        const waitMs = Math.max(0, API_POLICY.REQUEST_GAP_MS - (now - lastDispatchAt));
        activeCount++;

        setTimeout(async () => {
            lastDispatchAt = Date.now();
            try {
                const result = await next.taskFn();
                next.resolve(result);
            } catch (err) {
                next.reject(err);
            } finally {
                activeCount--;
                drainQueue();
            }
        }, waitMs);
    }

    function getApiKey() {
        return (App.store.getState().apiKey || '').trim();
    }

    function getProxyUrl() {
        return (App.store.getState().proxyUrl || '').trim().replace(/\/+$/, '');
    }

    function isRemoteHttpOrigin() {
        try {
            const proto = String(global.location?.protocol || '').toLowerCase();
            const host = String(global.location?.hostname || '').toLowerCase();
            if (proto !== 'http:' && proto !== 'https:') return false;
            return Boolean(host && host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]' && host !== '0.0.0.0');
        } catch (_) {
            return false;
        }
    }

    function shouldUseSameOriginProxy(apiKeyOverride) {
        const key = apiKeyOverride !== undefined ? String(apiKeyOverride || '').trim() : getApiKey();
        return !key && !getProxyUrl() && isRemoteHttpOrigin();
    }

    function hasGeminiAuth(apiKeyOverride) {
        const key = apiKeyOverride !== undefined ? String(apiKeyOverride || '').trim() : getApiKey();
        return Boolean(key || getProxyUrl() || shouldUseSameOriginProxy(key));
    }

    function buildGeminiUrl(subPath, apiKeyOverride) {
        const cleanSub = String(subPath || '').replace(/^\/+/, '');
        const proxy = getProxyUrl();
        if (proxy) {
            return `${proxy}/v1beta/${cleanSub}`;
        }
        if (shouldUseSameOriginProxy(apiKeyOverride)) {
            return `/v1beta/${cleanSub}`;
        }
        return `https://generativelanguage.googleapis.com/v1beta/${cleanSub}`;
    }

    function buildGeminiHeaders(apiKey, extra = {}, allowProxy = false) {
        const headers = { 'Content-Type': 'application/json', ...extra };
        if (apiKey) headers['x-goog-api-key'] = apiKey;
        if (allowProxy) {
            const pin = String(App.store?.getState?.()?.studioBridgeToken || '').trim();
            if (pin) headers['x-studio-token'] = pin;
        }
        return headers;
    }

    function getOpenAiKey() {
        return (App.store.getState().openaiKey || '').trim();
    }

    async function callOpenAiChatWithGeminiPayload(payload, { model = 'gpt-4o-mini', openaiKeyOverride, signal, timeoutMs } = {}) {
        const cleanKey = openaiKeyOverride !== undefined ? String(openaiKeyOverride).trim() : getOpenAiKey();
        if (!cleanKey) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập OpenAI API Key (sk-...). Hãy nhập trong tab Brand Kit & Cài Đặt hoặc dùng nút Mở ChatGPT Free.');
        }
        const chatUrl = OPENAI_CHAT_URL || 'https://api.openai.com/v1/chat/completions';
        const effectiveTimeout = Number(timeoutMs) || API_POLICY.REQUEST_TIMEOUT_MS || 28000;
        const userParts = Array.isArray(payload?.contents?.[0]?.parts)
            ? payload.contents[0].parts.map((p) => p?.text || '').filter(Boolean).join('\n')
            : '';
        const genCfg = payload?.generationConfig || {};
        const wantsJson = Boolean(genCfg.responseSchema || genCfg.responseMimeType === 'application/json');
        const systemPrompt = wantsJson
            ? 'Bạn là trợ lý sáng tạo nội dung chuyên nghiệp. LUÔN trả về DUY NHẤT 1 đối tượng hoặc mảng JSON hợp lệ khớp đúng tất cả tên trường được yêu cầu trong prompt, không viết markdown hay giải thích thêm.'
            : 'Bạn là trợ lý sáng tạo nội dung chuyên nghiệp.';

        const body = {
            model: /^gpt-/i.test(model) ? model : 'gpt-4o-mini',
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userParts + (wantsJson ? '\n\nCHỈ TRẢ VỀ JSON HỢP LỆ (đúng cấu trúc trường đã nêu).' : '') }
            ],
            ...(Number.isFinite(genCfg.maxOutputTokens) && !/^gpt-5/i.test(model) ? { max_tokens: Math.max(64, genCfg.maxOutputTokens) } : {}),
            ...(Number.isFinite(genCfg.temperature) && !/^gpt-5/i.test(model) ? { temperature: Math.min(1.2, Math.max(0, genCfg.temperature)) } : {}),
            ...(wantsJson && genCfg.responseSchema?.type !== 'ARRAY' ? { response_format: { type: 'json_object' } } : {})
        };

        const res = await scheduleTask(
            () =>
                fetchWithTimeout(
                    chatUrl,
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${cleanKey}`
                        },
                        body: JSON.stringify(body)
                    },
                    effectiveTimeout,
                    signal
                ),
            signal
        );

        if (!res.ok) {
            let msg = `OpenAI HTTP ${res.status}`;
            try {
                const errJson = await readJsonWithTimeout(res, 6000);
                msg = errJson?.error?.message || msg;
            } catch (errJsonErr) {
                console.debug('OpenAI error body was not JSON:', errJsonErr?.message || errJsonErr);
            }
            const isKey = res.status === 401 || res.status === 403 || /api.?key|incorrect/i.test(msg);
            const code = isKey ? 'INVALID_API_KEY' : res.status === 429 ? 'QUOTA_EXHAUSTED' : 'SERVER_ERROR';
            throw new ApiError(code, `OpenAI: ${msg}`, res.status);
        }

        const data = await readJsonWithTimeout(res, Math.min(25000, effectiveTimeout));
        const text = String(data?.choices?.[0]?.message?.content || '').trim();
        if (!text) {
            throw new ApiError('SERVER_ERROR', 'OpenAI GPT phản hồi rỗng.');
        }
        return {
            candidates: [{ content: { parts: [{ text }] } }],
            _provider: 'openai',
            _model: body.model
        };
    }

    async function testOpenAiKey(candidateKey, modelOverride = '') {
        const clean = String(candidateKey || '').trim();
        if (!clean) throw new ApiError('MISSING_API_KEY', 'Vui lòng nhập OpenAI API Key (sk-...)');
        const stateModel = App.store?.getState?.().textModel || '';
        const targetModel = /^gpt-/i.test(modelOverride || stateModel) ? (modelOverride || stateModel) : 'gpt-4o-mini';
        const res = await callOpenAiChatWithGeminiPayload(
            {
                contents: [{ parts: [{ text: 'Reply with OK' }] }],
                generationConfig: { maxOutputTokens: 64, temperature: 0.1 }
            },
            { model: targetModel, openaiKeyOverride: clean, timeoutMs: 18000 }
        );
        return {
            ok: true,
            provider: 'openai',
            activeModel: res._model || targetModel
        };
    }

    async function fetchWithTimeout(url, options = {}, timeoutMs = API_POLICY.REQUEST_TIMEOUT_MS || 22000, parentSignal = null) {
        const ctrl = new AbortController();
        let timedOut = false;
        const onParentAbort = () => ctrl.abort();
        if (parentSignal) {
            if (parentSignal.aborted) throw new DOMException('Aborted', 'AbortError');
            parentSignal.addEventListener('abort', onParentAbort, { once: true });
        }
        const timer = setTimeout(() => {
            timedOut = true;
            ctrl.abort();
        }, timeoutMs);
        try {
            return await fetch(url, { ...options, signal: ctrl.signal });
        } catch (err) {
            if (timedOut) {
                throw new ApiError('TIMEOUT', `Kết nối quá thời gian (${Math.round(timeoutMs / 1000)}s).`);
            }
            if (parentSignal && parentSignal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            throw err;
        } finally {
            clearTimeout(timer);
            if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
        }
    }

    async function readJsonWithTimeout(response, timeoutMs = 15000) {
        let timer;
        try {
            return await Promise.race([
                response.json(),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new ApiError('TIMEOUT', 'Đọc dữ liệu phản hồi AI bị quá thời gian.')), timeoutMs);
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchGeminiWithRetry(model, payload, { signal, apiKeyOverride, timeoutMs, retryOnTimeout = true } = {}) {
        const apiKey = apiKeyOverride !== undefined ? String(apiKeyOverride).trim() : getApiKey();
        const proxyUrl = getProxyUrl();
        const viaSameOrigin = shouldUseSameOriginProxy(apiKey);
        if (!apiKey && !proxyUrl && !viaSameOrigin) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key hoặc Proxy URL. Hãy bấm "Cài API Key" để thiết lập.');
        }
        const url = buildGeminiUrl(`models/${model}:generateContent`, apiKey);
        const effectiveTimeout = Number(timeoutMs) || API_POLICY.REQUEST_TIMEOUT_MS || 22000;

        return scheduleTask(async () => {
            for (let attempt = 0; attempt <= API_POLICY.MAX_RETRIES; attempt++) {
                if (signal && signal.aborted) {
                    throw new DOMException('Aborted', 'AbortError');
                }

                let response;
                try {
                    response = await fetchWithTimeout(
                        url,
                        {
                            method: 'POST',
                            headers: buildGeminiHeaders(apiKey, {}, Boolean(proxyUrl || viaSameOrigin)),
                            body: JSON.stringify(payload)
                        },
                        effectiveTimeout,
                        signal
                    );
                } catch (networkErr) {
                    if (networkErr.name === 'AbortError') throw networkErr;
                    if (networkErr.code === 'TIMEOUT') {
                        if (!retryOnTimeout || attempt === API_POLICY.MAX_RETRIES) throw networkErr;
                        await sleep(400, signal);
                        continue;
                    }
                    if (attempt === API_POLICY.MAX_RETRIES) {
                        throw new ApiError('NETWORK_ERROR', 'Không thể kết nối tới Gemini API. Kiểm tra lại mạng.');
                    }
                    await sleep(700 * Math.pow(2, attempt), signal);
                    continue;
                }

                if (response.ok) {
                    return await readJsonWithTimeout(response, Math.max(25000, effectiveTimeout));
                }

                const status = response.status;
                let errDetail = '';
                try {
                    const errJson = await readJsonWithTimeout(response, 8000);
                    errDetail = errJson?.error?.message || '';
                } catch (_) {
                    // ignore non-json error body
                }

                // NEVER retry client auth / invalid request errors (400, 401, 403, 404)
                if (status === 400 || status === 401 || status === 403 || status === 404) {
                    const isKeyErr = status === 401 || status === 403 || /api.?key/i.test(errDetail);
                    const code = isKeyErr ? 'INVALID_API_KEY' : 'BAD_REQUEST';
                    const friendly = isKeyErr
                        ? (viaSameOrigin
                            ? 'Chưa cài GEMINI_API_KEY trên Vercel (hoặc nhập Gemini API Key trong tab Brand Kit & Key).'
                            : 'API Key chưa được cấu hình hoặc không hợp lệ.')
                        : errDetail || `Yêu cầu không hợp lệ (HTTP ${status}).`;
                    throw new ApiError(code, friendly, status);
                }

                // Do NOT retry 429 when it is a Daily Quota (PerDay) or Free-Tier limit: 0
                if (status === 429 && /limit:\s*0|PerDay|daily|billing/i.test(errDetail)) {
                    const reason = /limit:\s*0/i.test(errDetail)
                        ? `Model ${model} có limit=0 (chưa bật Billing hoặc không có quota miễn phí).`
                        : `Model ${model} đã hết hạn mức ngày (RPD). Chờ qua ngày mới hoặc đổi Key.`;
                    throw new ApiError('QUOTA_EXHAUSTED', `${reason} (${errDetail.slice(0, 120)})`, 429);
                }

                // Fast switch on 429 so fallback loop moves immediately to another free model (e.g. Gemma/Flash-Lite)
                if (status === 429) {
                    const shortErr = errDetail ? ` — ${errDetail.slice(0, 120)}` : '';
                    throw new ApiError('RATE_LIMITED', `Model ${model} chạm giới hạn 429${shortErr}`, 429);
                }

                const isRetryable = API_POLICY.RETRYABLE_STATUSES.includes(status);
                if (!isRetryable || attempt >= API_POLICY.MAX_RETRIES) {
                    throw new ApiError('SERVER_ERROR', errDetail || `Lỗi máy chủ Gemini (HTTP ${status}).`, status);
                }

                const retryAfterSec = parseInt(response.headers.get('Retry-After') || '0', 10);
                const backoffMs = retryAfterSec > 0 && retryAfterSec <= 5 ? retryAfterSec * 1000 : 1200 * Math.pow(2, attempt);
                await sleep(Math.min(backoffMs, 3000), signal);
            }
        }, signal);
    }

    function dedupedCall(dedupKey, fn) {
        if (inFlight.has(dedupKey)) {
            return inFlight.get(dedupKey);
        }
        const promise = Promise.resolve()
            .then(fn)
            .finally(() => inFlight.delete(dedupKey));
        inFlight.set(dedupKey, promise);
        return promise;
    }

    function checkCooldown(actionName, cooldownMs) {
        const now = Date.now();
        const until = cooldowns.get(actionName) || 0;
        if (now < until) {
            const remainSec = Math.ceil((until - now) / 1000);
            throw new ApiError('COOLDOWN', `Vui lòng đợi ${remainSec}s trước khi gọi lại để tránh spam API.`);
        }
        cooldowns.set(actionName, now + cooldownMs);
    }

    function extractCandidateText(res) {
        const parts = res?.candidates?.[0]?.content?.parts;
        if (!Array.isArray(parts) || parts.length === 0) return '';
        const answerParts = parts.filter((p) => p && !p.thought && typeof p.text === 'string' && p.text.trim());
        if (answerParts.length > 0) {
            return answerParts.map((p) => p.text).join('\n').trim();
        }
        const anyText = parts.find((p) => p && typeof p.text === 'string' && p.text.trim());
        return anyText ? anyText.text.trim() : '';
    }

    function scoreDiscoveredTextModel(id, tier = 'fast') {
        const lower = id.toLowerCase();
        const isQuality = tier === 'quality';
        if (lower === 'gemini-4-carbon') return isQuality ? 108 : 72;
        if (lower === 'gemini-4-neon') return isQuality ? 106 : 85;
        if (lower === 'gemini-4-hydrogen') return isQuality ? 105 : 98;
        if (lower === 'gemini-3.5-flash-lite') return isQuality ? 91 : 100;
        if (lower === 'gemini-3.1-flash-lite') return isQuality ? 88 : 95;
        if (lower.includes('hydrogen')) return isQuality ? 95 : 88;
        if (lower.includes('neon') || lower.includes('carbon')) {
            return isQuality ? 92 : 50;
        }
        if (lower.includes('flash-lite')) return 80;
        if (lower.includes('flash')) return 75;
        if (lower.startsWith('gemma-4-31b')) return 64;
        if (lower.startsWith('gemma-4')) return 60;
        if (lower.includes('gemma')) return 48;
        return 40;
    }

    async function discoverAvailableTextModels(apiKey, { signal, forceRefresh = false, tier = 'fast' } = {}) {
        const cleanKey = String(apiKey || '').trim();
        const proxyUrl = getProxyUrl();
        const viaSameOrigin = shouldUseSameOriginProxy(cleanKey);
        if (!cleanKey && !proxyUrl && !viaSameOrigin) return [];
        const keyHash = hashString(`${cleanKey}|${proxyUrl || (viaSameOrigin ? 'vercel' : '')}|${tier}`);
        if (!forceRefresh && caches.modelsByKey.has(keyHash)) {
            return caches.modelsByKey.get(keyHash);
        }
        const ssKey = `reels_discovered_models_v2_${keyHash}`;
        if (!forceRefresh) {
            try {
                const rawCached = global.sessionStorage?.getItem(ssKey);
                if (rawCached) {
                    const parsed = JSON.parse(rawCached);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        caches.modelsByKey.set(keyHash, parsed);
                        return parsed;
                    }
                }
            } catch (ssReadErr) {
                console.debug('SessionStorage model cache read skipped:', ssReadErr?.message || ssReadErr);
            }
        }
        try {
            const url = buildGeminiUrl('models?pageSize=100', cleanKey);
            const headers = buildGeminiHeaders(cleanKey, {}, Boolean(proxyUrl || viaSameOrigin));
            delete headers['Content-Type'];
            const res = await fetchWithTimeout(
                url,
                {
                    method: 'GET',
                    headers
                },
                8500,
                signal
            );
            if (!res.ok) return [];
            const data = await readJsonWithTimeout(res, 8500);
            const list = Array.isArray(data?.models) ? data.models : [];
            const excludedRx = /embedding|imagen|nano-banana|image|tts|live|omni|genie|lyria|transcribe|robotics|computer-use|deep-research|decision|aqa|thinking|audio/i;
            const filtered = list
                .filter((m) => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
                .map((m) => String(m.name || '').replace(/^models\//, '').trim())
                .filter((id) => id && !excludedRx.test(id))
                .sort((a, b) => scoreDiscoveredTextModel(b, tier) - scoreDiscoveredTextModel(a, tier));
            caches.modelsByKey.set(keyHash, filtered);
            try {
                global.sessionStorage?.setItem(ssKey, JSON.stringify(filtered));
            } catch (ssWriteErr) {
                console.debug('SessionStorage model cache write skipped:', ssWriteErr?.message || ssWriteErr);
            }
            return filtered;
        } catch (err) {
            if (err.name === 'AbortError') throw err;
            return [];
        }
    }

    function adaptPayloadForModel(modelName, payload) {
        const isGemma = /^gemma-/i.test(String(modelName || ''));
        if (!isGemma) return payload;
        const nextPayload = { ...payload };
        delete nextPayload.tools;
        if (!payload?.generationConfig) return nextPayload;
        const nextConfig = { ...payload.generationConfig };
        const wantsJson = Boolean(nextConfig.responseSchema || nextConfig.responseMimeType === 'application/json');
        delete nextConfig.responseSchema;
        delete nextConfig.responseMimeType;
        if (!wantsJson || !Array.isArray(payload.contents) || payload.contents.length === 0) {
            return { ...nextPayload, generationConfig: nextConfig };
        }
        const nextContents = payload.contents.map((c, idx) => {
            if (idx !== 0 || !Array.isArray(c.parts) || c.parts.length === 0) return c;
            const firstText = String(c.parts[0]?.text || '');
            if (/chỉ trả về.*json/i.test(firstText)) return c;
            const jsonGuard = '\n\nQUAN TRỌNG: CHỈ TRẢ VỀ DUY NHẤT 1 KHỐI JSON HỢP LỆ (KHÔNG giải thích thêm ngoài JSON).';
            const nextParts = c.parts.map((p, pIdx) => (pIdx === 0 && typeof p.text === 'string' ? { ...p, text: p.text + jsonGuard } : p));
            return { ...c, parts: nextParts };
        });
        return { ...nextPayload, contents: nextContents, generationConfig: nextConfig };
    }

    async function fetchTextWithFallback(payload, { signal, apiKeyOverride, timeoutMs, maxAttempts = 7, tier = 'fast' } = {}) {
        const st = App.store?.getState?.() || {};
        const aiProvider = st.aiProvider || 'auto';
        const preferred = st.textModel || 'auto';
        const activeKey = apiKeyOverride !== undefined ? String(apiKeyOverride).trim() : getApiKey();
        const proxyUrl = getProxyUrl();
        const viaSameOrigin = shouldUseSameOriginProxy(activeKey);
        const openAiKey = getOpenAiKey();

        const forceOpenAi =
            apiKeyOverride === undefined &&
            (aiProvider === 'openai' || /^gpt-/i.test(preferred) || (aiProvider === 'auto' && !activeKey && !proxyUrl && !viaSameOrigin && Boolean(openAiKey)));

        if (forceOpenAi) {
            const gptModel = /^gpt-/i.test(preferred) ? preferred : 'gpt-4o-mini';
            const gptRes = await callOpenAiChatWithGeminiPayload(payload, {
                model: gptModel,
                signal,
                timeoutMs
            });
            lastActiveTextModel = gptRes._model || gptModel;
            return gptRes;
        }

        if (!activeKey && !proxyUrl && !viaSameOrigin) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key, Proxy URL hoặc OpenAI API Key. Hãy cài Key trong tab "Brand Kit & Key" hoặc dùng nút "Prompt ChatGPT Free".');
        }
        const cacheKey = hashString(`${activeKey}|${proxyUrl || (viaSameOrigin ? 'vercel' : '')}|${tier}`);
        let cachedDiscovered = caches.modelsByKey.get(cacheKey) || [];
        if (cachedDiscovered.length === 0) {
            cachedDiscovered = await discoverAvailableTextModels(activeKey, { signal, tier }).catch(() => []);
        }
        const staticCandidates = tier === 'quality'
            ? [MODELS.TEXT_PRO || 'gemini-4-hydrogen', MODELS.TEXT, ...(MODELS.TEXT_FALLBACKS || [])]
            : [MODELS.TEXT, ...(MODELS.TEXT_FALLBACKS || [])];

        // Prioritize models actually discovered on this API key to avoid 404/paid-only loops
        const initialList = cachedDiscovered.length > 0
            ? [
                  preferred && preferred !== 'auto' ? preferred : null,
                  lastActiveTextModel && cachedDiscovered.includes(lastActiveTextModel) ? lastActiveTextModel : null,
                  ...cachedDiscovered.slice(0, 8),
                  ...staticCandidates
              ]
            : [
                  preferred && preferred !== 'auto' ? preferred : null,
                  lastActiveTextModel || null,
                  ...staticCandidates
              ];

        const tried = new Set();
        const queue = [];
        const cooledQueue = [];
        initialList.filter((m) => Boolean(m) && !exhaustedModels.has(m)).forEach((m) => {
            if (isModelCoolingDown(m)) {
                if (!cooledQueue.includes(m)) cooledQueue.push(m);
            } else if (!queue.includes(m)) {
                queue.push(m);
            }
        });
        cooledQueue
            .sort((a, b) => (rateLimitedUntil.get(a) || 0) - (rateLimitedUntil.get(b) || 0))
            .forEach((m) => {
                if (!queue.includes(m)) queue.push(m);
            });
        if (queue.length === 0) {
            initialList.filter(Boolean).forEach((m) => {
                if (!queue.includes(m)) queue.push(m);
            });
        }

        let lastErr = null;
        let didDiscoverLive = cachedDiscovered.length > 0;
        const perCallTimeout = Number(timeoutMs) || API_POLICY.REQUEST_TIMEOUT_MS || 22000;
        const maxWallMs = Math.max(perCallTimeout * 2.6, 105000);
        const loopStartAt = Date.now();
        let attemptCount = 0;

        for (let idx = 0; idx < queue.length && attemptCount < maxAttempts; idx++) {
            if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
            if (Date.now() - loopStartAt > maxWallMs && attemptCount >= 1) {
                throw lastErr || new ApiError('TIMEOUT', 'Kết nối AI vượt thời gian chờ tổng thể. Vui lòng thử lại.');
            }
            const modelName = queue[idx];
            if (tried.has(modelName)) continue;
            tried.add(modelName);
            attemptCount++;
            const adaptedPayload = adaptPayloadForModel(modelName, payload);
            try {
                const res = await fetchGeminiWithRetry(modelName, adaptedPayload, {
                    signal,
                    apiKeyOverride,
                    timeoutMs: perCallTimeout,
                    retryOnTimeout: queue.length <= 1
                });
                lastActiveTextModel = modelName;
                return res;
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                if (err.code === 'QUOTA_EXHAUSTED') {
                    exhaustedModels.add(modelName);
                } else if (err.code === 'RATE_LIMITED') {
                    markModelRateLimited(modelName, 62000);
                }
                lastErr = err;
                const shouldFallback =
                    err.status === 400 ||
                    err.status === 404 ||
                    err.status === 429 ||
                    err.status === 500 ||
                    err.status === 502 ||
                    err.status === 503 ||
                    err.status === 504 ||
                    err.code === 'TIMEOUT' ||
                    err.code === 'QUOTA_EXHAUSTED' ||
                    err.code === 'RATE_LIMITED' ||
                    err.code === 'SERVER_ERROR';

                if (!didDiscoverLive && (err.status === 404 || err.status === 429 || err.code === 'QUOTA_EXHAUSTED')) {
                    didDiscoverLive = true;
                    const discovered = await discoverAvailableTextModels(activeKey, { signal, tier });
                    if (discovered.length > 0) {
                        queue.length = idx + 1;
                        discovered.slice(0, 8).forEach((dm) => {
                            if (!tried.has(dm) && !exhaustedModels.has(dm) && !queue.includes(dm)) queue.push(dm);
                        });
                    }
                }

                if (!shouldFallback || idx === queue.length - 1 || attemptCount >= maxAttempts) {
                    throw err;
                }
                console.warn(`Text model ${modelName} unavailable (${err.status || err.code}), switching to ${queue[idx + 1]}`);
            }
        }
        throw lastErr || new ApiError('SERVER_ERROR', 'Không có model văn bản khả dụng.');
    }

    async function testApiKey(candidateKey) {
        const clean = String(candidateKey || '').trim();
        const proxyUrl = getProxyUrl();
        const viaSameOrigin = shouldUseSameOriginProxy(clean);
        if (!clean && !proxyUrl && !viaSameOrigin) throw new ApiError('MISSING_API_KEY', 'Vui lòng nhập API Key hoặc cấu hình Backend Proxy URL');

        const discoveredModels = await discoverAvailableTextModels(clean, { forceRefresh: true });
        const payload = {
            contents: [{ parts: [{ text: 'Reply with OK' }] }],
            generationConfig: { maxOutputTokens: 256, temperature: 0.1 }
        };
        const res = await fetchTextWithFallback(payload, { apiKeyOverride: clean });
        const replyText = extractCandidateText(res);
        if (!replyText) {
            throw new ApiError('SERVER_ERROR', 'API phản hồi rỗng. Vui lòng thử lại hoặc đổi model khác trong Cài đặt.');
        }
        return {
            ok: true,
            activeModel: lastActiveTextModel || MODELS.TEXT,
            discoveredModels
        };
    }

    const TONE_GUIDES = {
        viral: 'Phong cách TRIỆU VIEW BẮT TREND: Hook cực gắt dưới 15 từ đánh thẳng vào sai lầm/bí mật/tình huống thực tế; văn nói đời thường gãy gọn ("Khoan đã...", "Nghe vô lý nhưng..."); có bước ngoặt bất ngờ ở cảnh cuối; CTA đặt câu hỏi kích thích bình luận.',
        'comedy-45s': 'Phong cách KỂ CHUYỆN HÀI ĐỜI THƯỜNG (CHUYỆN GÌ CŨNG KỂ): Kể chuyện đời thường theo cách không bình thường — hài hước, gần gũi, châm biếm nhẹ nhàng mà thâm thúy theo cấu trúc: Mở đầu hook -> Tình huống -> Cao trào -> Punchline -> Câu hỏi kết (giãn đủ số cảnh và số từ theo thời lượng mục tiêu).',
        funny: 'Phong cách HÀI XÉO XẮT / GEN Z: Tự trào, lầy lội, duyên dáng nhưng văn minh; câu ngắn tung hứng với bạn thân; CTA rủ bạn bè vào điểm danh.',
        drama: 'Phong cách CẢNH BÁO / KỊCH TÍNH: Mở đầu khẩn cấp gây chú ý ("Dừng lại 3 giây nếu bạn đang..."); chỉ rõ rủi ro mất tiền/sức khỏe có căn cứ thực tế; giải pháp an toàn; CTA nhắc người thân lưu ý.',
        healing: 'Phong cách TÂM SỰ / CHỮA LÀNH: Thủ thỉ gần gũi, chạm đúng nỗi lòng người đi làm/người trẻ; hình ảnh đời thường ấm áp; CTA tạo cảm giác được lắng nghe.'
    };

    const CREATOR_ETHICS_AND_POLICY_RULE = `NGUYÊN TẮC CREATOR CHUYÊN NGHIỆP (BẮT BUỘC TUÂN THỦ):
- CHỐNG TIN GIẢ & SAI SỰ THẬT: Tuyệt đối KHÔNG tự bịa số liệu thống kê, tỷ lệ phần trăm giả ("98,7% chuyên gia...", "Đại học X vừa công bố...") hay trích dẫn nghiên cứu không có thật; nếu chia sẻ mẹo/kinh nghiệm, diễn đạt trung thực ("nhiều người thường gặp", "một thói quen hữu ích", "theo kinh nghiệm thực tế").
- TUÂN THỦ CHÍNH SÁCH FACEBOOK REELS / TIKTOK / YOUTUBE SHORTS: Tuyệt đối KHÔNG cam kết chữa bệnh 100%, KHÔNG hứa làm giàu phi thực tế ("lãi 100%, không rủi ro"), KHÔNG kích động thù ghét/bạo lực, KHÔNG dụ tương tác spam ("tag 5 người nhận quà", "không follow sẽ xui").`;

    async function generateConnectedSeries({ topic, episodeCount = 5, scenesPerEp = 8, tone = 'viral', signal }) {
        checkCooldown('generateSeries', API_POLICY.DUMP_COOLDOWN_MS);

        const epCount = Math.max(2, Math.min(8, parseInt(episodeCount, 10) || 5));
        const scCount = Math.max(5, Math.min(35, parseInt(scenesPerEp, 10) || 8));
        const toneRule = TONE_GUIDES[tone] || TONE_GUIDES.viral;

        const prompt = `Bạn là Giám đốc Nội dung chuyên xây dựng CHUỖI SERI REELS/TIKTOK NHIỀU TẬP LIÊN HOÀN để khán giả theo dõi ngày này qua ngày khác.
Chủ đề seri: "${topic}"
Số tập cần tạo: ${epCount} tập liên tiếp (Tập 1 → Tập ${epCount}).
Số cảnh lời thoại mỗi tập: đúng ${scCount} cảnh (12–20 từ/cảnh, văn nói tự nhiên cực cuốn).
${toneRule}

QUY TẮC TIẾP NỐI CỐT TRUYỆN BẮT BUỘC:
1. Tập 1 mở màn hấp dẫn và kết thúc bằng 1 câu MÓC CÂU (cliffhanger) dẫn sang Tập 2.
2. Từ Tập 2 trở đi, Cảnh 1 (hook) PHẢI nhắc khéo lại diễn biến tập trước ("Tiếp nối tập trước...", "Sau chuyện hôm qua...", "Đoán xem điều gì xảy ra tiếp...") rồi đi sâu vào diễn biến mới, KHÔNG kể lại nội dung đã nói ở tập trước.
3. Mỗi tập có "scenes" gồm đúng ${scCount} câu lời thoại chi tiết từng bước rõ ràng.
4. "cliffhanger": Tóm tắt ngắn 1 câu điều còn bỏ ngỏ để làm cầu nối viết tiếp tập sau nữa.
5. "hashtags": 4–5 hashtag tiếng Việt không dấu phù hợp seri.`;

        const creativeSeed = createCreativeToken();
        const payload = {
            contents: [{ parts: [{ text: `${prompt}\nMã sáng tạo phiên mới: ${creativeSeed} (tạo cốt truyện độc đáo khác biệt).` }] }],
            generationConfig: {
                temperature: 1.02,
                topP: 0.95,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        seriesTitle: { type: 'STRING' },
                        episodes: {
                            type: 'ARRAY',
                            items: {
                                type: 'OBJECT',
                                properties: {
                                    episodeNumber: { type: 'INTEGER' },
                                    title: { type: 'STRING' },
                                    hook: { type: 'STRING' },
                                    scenes: { type: 'ARRAY', items: { type: 'STRING' } },
                                    cta: { type: 'STRING' },
                                    cliffhanger: { type: 'STRING' },
                                    hashtags: { type: 'STRING' }
                                },
                                required: ['episodeNumber', 'title', 'hook', 'scenes', 'cta', 'cliffhanger', 'hashtags']
                            }
                        }
                    },
                    required: ['seriesTitle', 'episodes']
                }
            }
        };

        return dedupedCall(`series:${tone}:${epCount}:${scCount}:${hashString(topic || '')}`, async () => {
            const result = await fetchTextWithFallback(payload, { signal, timeoutMs: scCount >= 14 ? 60000 : 35000 });
            const raw = extractCandidateText(result);
            const parsed = safeExtractJsonFromText(raw);
            if (!parsed || !Array.isArray(parsed.episodes) || parsed.episodes.length === 0) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về đúng cấu trúc chuỗi Seri');
            }
            const out = {
                seriesTitle: String(parsed.seriesTitle || topic).trim(),
                episodes: parsed.episodes.slice(0, epCount).map((ep, idx) => ({
                    episodeNumber: Number(ep.episodeNumber) || idx + 1,
                    title: String(ep.title || `Tập ${idx + 1}: ${topic}`).trim(),
                    hook: String(ep.hook || '').trim(),
                    scenes: Array.isArray(ep.scenes) ? ep.scenes.map((s) => String(s || '').trim()).filter(Boolean) : [],
                    cta: String(ep.cta || '').trim(),
                    cliffhanger: String(ep.cliffhanger || '').trim(),
                    hashtags: String(ep.hashtags || '#seri #reelsvn').trim()
                }))
            };
            recordCreativeItems([out.seriesTitle, ...out.episodes.map((e) => e.title)]);
            return out;
        });
    }

    async function generateNextSeriesEpisode({ seriesTitle, previousEpisodes, scenesPerEp = 8, tone = 'viral', signal }) {
        checkCooldown('nextEpisode', API_POLICY.REWRITE_COOLDOWN_MS);

        const nextEpNum = previousEpisodes.length + 1;
        const scCount = Math.max(5, Math.min(35, parseInt(scenesPerEp, 10) || 8));
        const toneRule = TONE_GUIDES[tone] || TONE_GUIDES.viral;
        const creativeSeed = createCreativeToken();
        const historySummary = previousEpisodes
            .map((ep, i) => `Tập ${ep.episodeNumber || i + 1} (${ep.title}): Hook="${ep.hook}" | Móc câu="${ep.cliffhanger || ep.cta}"`)
            .join('\n');

        const prompt = `Bạn đang viết tiếp TẬP ${nextEpNum} cho chuỗi Seri "${seriesTitle}" (mã sáng tạo ${creativeSeed}).
Tóm tắt các tập đã có trước đó:
${historySummary}

Hãy sáng tạo Tập ${nextEpNum} nối tiếp liền mạch với các tập trên (tạo bước ngoặt mới bất ngờ, không lặp lại ý cũ, phải giải quyết móc câu tập ${nextEpNum - 1} và mở ra móc câu mới cho Tập ${nextEpNum + 1}).
${toneRule}
Trả về đúng 1 JSON object có:
- episodeNumber: ${nextEpNum}
- title: Tiêu đề Tập ${nextEpNum} hấp dẫn
- hook: Câu mở đầu 3s nối tiếp trực tiếp từ tập trước
- scenes: Mảng đúng ${scCount} câu lời thoại chi tiết (12–20 từ/cảnh)
- cta: Lời kết + hẹn xem Tập ${nextEpNum + 1}
- cliffhanger: Tóm tắt ngắn điểm mở cho tập tiếp theo nữa
- hashtags: 4–5 hashtag tiếng Việt.`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: 1.02,
                topP: 0.95,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        episodeNumber: { type: 'INTEGER' },
                        title: { type: 'STRING' },
                        hook: { type: 'STRING' },
                        scenes: { type: 'ARRAY', items: { type: 'STRING' } },
                        cta: { type: 'STRING' },
                        cliffhanger: { type: 'STRING' },
                        hashtags: { type: 'STRING' }
                    },
                    required: ['episodeNumber', 'title', 'hook', 'scenes', 'cta', 'cliffhanger', 'hashtags']
                }
            }
        };

        return dedupedCall(`next-ep:${nextEpNum}:${hashString(seriesTitle || '')}`, async () => {
            const result = await fetchTextWithFallback(payload, { signal });
            const raw = extractCandidateText(result);
            const ep = safeExtractJsonFromText(raw);
            if (!ep || !ep.title) throw new ApiError('INVALID_JSON', 'Không nhận được tập tiếp theo từ AI');
            return {
                episodeNumber: Number(ep.episodeNumber) || nextEpNum,
                title: String(ep.title || `Tập ${nextEpNum}: ${seriesTitle}`).trim(),
                hook: String(ep.hook || '').trim(),
                scenes: Array.isArray(ep.scenes) ? ep.scenes.map((s) => String(s || '').trim()).filter(Boolean) : [],
                cta: String(ep.cta || '').trim(),
                cliffhanger: String(ep.cliffhanger || '').trim(),
                hashtags: String(ep.hashtags || '#seri #reelsvn').trim()
            };
        });
    }

    function describeAspectFraming(aspectRatio = '9:16') {
        const key = String(aspectRatio || '9:16').trim();
        if (key === '16:9') {
            return { key: '16:9', orientation: 'widescreen horizontal 16:9', target: 'YouTube 16:9 / Facebook Watch' };
        }
        if (key === '1:1') {
            return { key: '1:1', orientation: 'square 1:1', target: 'Facebook / Instagram / Threads Square' };
        }
        if (key === '4:5') {
            return { key: '4:5', orientation: 'portrait 4:5', target: 'Facebook / Instagram Feed Portrait' };
        }
        return { key: '9:16', orientation: 'vertical 9:16', target: 'TikTok / Facebook Reels / YouTube Shorts' };
    }

    async function generateRealisticVisualPrompts({ title, sceneTexts, consistencyBible = '', aspectRatio = '', signal }) {
        const cleanTexts = (sceneTexts || []).map((t) => String(t || '').trim()).filter(Boolean);
        const creativeSeed = createCreativeToken();
        const resolvedBible = App.brandKit?.getCharacterBible?.(consistencyBible) || String(consistencyBible || '').trim();
        const ratioInfo = describeAspectFraming(aspectRatio || App.mediaEngine?.getAspectRatioSpec?.()?.key || '9:16');

        return dedupedCall(`prompts-v2:${ratioInfo.key}:${hashString((title || '') + '|' + cleanTexts.join('|'))}`, async () => {
            const prompt = `You are a Viral Video Visual Director in Vietnam (session ${creativeSeed}). Given a ${ratioInfo.orientation} video for ${ratioInfo.target} titled "${title}" and ${cleanTexts.length} Vietnamese narration segments, write ${cleanTexts.length} distinct English image prompts (1 per segment).
CRITICAL RULES:
${resolvedBible ? `- CHARACTER & BRAND BIBLE (MUST keep this exact character/look consistent across scenes): "${resolvedBible}"` : '- Include authentic Vietnamese daily life / office / street details.'}
- Every prompt MUST visually depict the EXACT specific situation, objects, setting, emotion, and action described in its corresponding narration segment!
- Vary camera angles (extreme close-up POV hands, over-the-shoulder desk view, wide atmospheric room, moody night lighting, sunlit cafe, bustling office) so NO two consecutive scenes look repetitive!
- Composition framed cleanly for ${ratioInfo.orientation} (${ratioInfo.key}), high detail, crisp clarity, NO text/subtitles/watermarks inside the image.
Narration segments:
${cleanTexts.map((s, idx) => `${idx + 1}. ${s}`).join('\n')}`;

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 0.96,
                    topP: 0.95,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'ARRAY',
                        items: { type: 'STRING' }
                    }
                }
            };

            const result = await fetchTextWithFallback(payload, { signal });
            const raw = extractCandidateText(result);
            const parsed = safeExtractJsonFromText(raw);
            if (!Array.isArray(parsed) || parsed.length < cleanTexts.length) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về đủ gợi ý khung hình cho từng cảnh.');
            }
            return parsed.slice(0, cleanTexts.length);
        });
    }

    async function generateCartoonVisualPrompts({ title, beatTexts, storyboard, consistencyBible = '', aspectRatio = '', signal }) {
        const cleanTexts = (beatTexts || []).map((t) => String(t || '').trim()).filter(Boolean);
        if (cleanTexts.length === 0) return [];
        const creativeSeed = createCreativeToken();
        const resolvedBible = App.brandKit?.getCharacterBible?.(consistencyBible) || String(consistencyBible || '').trim();
        const ratioInfo = describeAspectFraming(aspectRatio || App.mediaEngine?.getAspectRatioSpec?.()?.key || '9:16');

        return dedupedCall(`cartoon-prompts-v1:${ratioInfo.key}:${hashString((title || '') + '|' + cleanTexts.join('|'))}`, async () => {
            const specs = cleanTexts
                .map((s, idx) => {
                    const sb = Array.isArray(storyboard) ? storyboard[idx] : null;
                    const hint = sb?.visualSubject ? ` (Scene focus: ${sb.visualSubject}, angle: ${sb.layout || 'medium shot'})` : '';
                    return `${idx + 1}. "${s}"${hint}`;
                })
                .join('\n');

            const prompt = `You are a 2D/3D Animation Art Director creating prompts for Imagen / Nano Banana frames (${ratioInfo.orientation} for ${ratioInfo.target}, creative session ${creativeSeed}).
Video title: "${title}"
${resolvedBible ? `BRAND CHARACTER BIBLE (MUST keep this exact lead character appearance, outfit, glasses/accessories, and warm color palette consistent in every frame): "${resolvedBible}"` : 'Maintain consistent lead character styling across all frames (friendly modern young Vietnamese creator/office character, crisp clean #1e293b ink linework, flat cel-shading with soft highlights, cozy/modern palette matching clean 2D animated explainer videos).'}
Write ${cleanTexts.length} English image prompts (1 per spoken line) following these strict rules:
- EVERY frame MUST visually illustrate the EXACT object, action, posture, and emotion mentioned in that specific Vietnamese spoken line (vary camera framing: wide team room, over-the-shoulder dual monitors, medium close-up, POV hands holding object, split comparison).
- Pure 2D flat cel-shaded cartoon illustration style — clean lines, vibrant readable silhouettes.
- STRICTLY ZERO text, ZERO words, ZERO subtitles, ZERO speech bubble letters, ZERO watermarks inside the image.
Spoken lines:
${specs}`;

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 0.96,
                    topP: 0.95,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'ARRAY',
                        items: { type: 'STRING' }
                    }
                }
            };
            const result = await fetchTextWithFallback(payload, { signal });
            const raw = extractCandidateText(result);
            const parsed = safeExtractJsonFromText(raw);
            if (!Array.isArray(parsed) || parsed.length < cleanTexts.length) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về đủ mô tả hoạt hình 2D cho từng cảnh.');
            }
            return parsed.slice(0, cleanTexts.length);
        });
    }

    async function generateGoogleFlowPrompts({ title = '', scenes = [], consistencyBible = '', tone = 'viral', aspectRatio = '', signal } = {}) {
        const cleanScenes = (scenes || []).map((t) => String(t || '').trim());
        const nonEmptyCount = cleanScenes.filter(Boolean).length;
        if (nonEmptyCount === 0) return [];

        const creativeSeed = createCreativeToken();
        const bibleNote = App.brandKit?.getCharacterBible?.(consistencyBible) || String(consistencyBible || '').trim();
        const ratioInfo = describeAspectFraming(aspectRatio || App.mediaEngine?.getAspectRatioSpec?.()?.key || '9:16');
        const CHUNK_SIZE = 15;
        const results = new Array(cleanScenes.length);
        let prevBatchTailPrompt = '';

        for (let start = 0; start < cleanScenes.length; start += CHUNK_SIZE) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const slice = cleanScenes.slice(start, start + CHUNK_SIZE);
            const numberedLines = slice
                .map((txt, localIdx) => `${start + localIdx + 1}. "${txt || title || 'Atmospheric establishing shot'}"`)
                .join('\n');

            const ratioLabelVi = ratioInfo.key === '16:9' ? 'khung hình ngang 16:9' : ratioInfo.key === '4:5' ? 'khung hình dọc 4:5' : ratioInfo.key === '1:1' ? 'khung hình vuông 1:1' : 'khung hình dọc 9:16';
            const prompt = `Bạn là Đạo Diễn Hình Ảnh & Video AI chuyên viết Prompt TIẾNG VIỆT chuẩn cho Google Flow (Nano Banana Keyframe + Veo 3.1 Image-to-Video, ${ratioLabelVi}, 1080p, phiên ${creativeSeed}) để ghép khớp 100% với giọng thuyết minh tiếng Việt thu riêng.
Tiêu đề video: "${title}"
Gu nội dung: "${tone}"
${bibleNote ? `Hồ sơ nhất quán nhân vật & bối cảnh (BẮT BUỘC giữ nguyên tạo hình, trang phục, tông màu ánh sáng xuyên suốt mọi cảnh): "${bibleNote}"` : 'Giữ bối cảnh Việt Nam đời thực chân thực, ánh sáng tự nhiên và tông màu điện ảnh đồng nhất xuyên suốt các cảnh.'}
${prevBatchTailPrompt ? `Điểm nối thị giác từ cảnh trước (giữ nguyên nhân vật & ánh sáng): "${prevBatchTailPrompt.slice(0, 180)}"` : ''}

Hãy viết ĐÚNG ${slice.length} bộ Prompt cho Google Flow BẰNG TIẾNG VIỆT (mỗi cảnh lời thoại tương ứng 1 bộ):
QUY TẮC BẮT BUỘC:
1. "keyframePrompt" (40–65 từ): Prompt tạo ẢNH TĨNH GỐC (Nano Banana) khóa khuôn mặt, trang phục, đạo cụ, bối cảnh Việt Nam thật như ảnh chụp 35mm f/1.8, ánh sáng điện ảnh, ${ratioLabelVi}. Ghi rõ: "Ảnh chụp chân thực như thật, không chữ, không watermark".
2. "veoPrompt" (45–80 từ): Prompt Image-to-Video (chuyển động từ ảnh keyframe trên trong 5–6 giây): mô tả chuyển động tự nhiên của nhân vật (ánh mắt, cử chỉ tay, biểu cảm khớp đúng cảm xúc câu thoại), chuyển động máy quay mượt (đẩy máy chậm, bám theo, lia nhẹ) + chỉ dẫn âm thanh môi trường (tiếng mưa/tiếng bàn phím/không gian quán cà phê). TUYỆT ĐỐI KHÔNG viết lời thoại nhân vật nói trong Veo (ghi rõ: "Không lời thoại, không khẩu hình nói đè, chỉ chuyển động tự nhiên và âm thanh môi trường, không chữ phụ đề, không watermark").

Danh sách các cảnh lời thoại (lời đọc ~5-6 giây/cảnh):
${numberedLines}

Trả về MẢNG JSON gồm ĐÚNG ${slice.length} object theo thứ tự:
- keyframePrompt: Prompt tạo ảnh gốc Nano Banana.
- veoPrompt: Prompt chuyển động Veo 3.1 Image-to-Video (không lời thoại).
- cameraMove: Gợi ý góc máy 2–5 từ tiếng Việt.
- durationHint: Thời lượng clip khuyến nghị ("5s", "6s" hoặc "8s").`;

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 0.85,
                    topP: 0.94,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'ARRAY',
                        items: {
                            type: 'OBJECT',
                            properties: {
                                keyframePrompt: { type: 'STRING' },
                                veoPrompt: { type: 'STRING' },
                                cameraMove: { type: 'STRING' },
                                durationHint: { type: 'STRING' }
                            },
                            required: ['keyframePrompt', 'veoPrompt', 'cameraMove', 'durationHint']
                        }
                    }
                }
            };

            const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 36000 });
            const raw = extractCandidateText(res);
            const parsed = safeExtractJsonFromText(raw);
            if (!Array.isArray(parsed) || parsed.length === 0) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về danh sách prompt Google Flow hợp lệ. Vui lòng thử lại.');
            }

            for (let i = 0; i < slice.length; i++) {
                const item = parsed[i];
                const veoPrompt = String(item?.veoPrompt || '').trim();
                const keyframePrompt = String(item?.keyframePrompt || '').trim();
                if (!veoPrompt) {
                    throw new ApiError('INVALID_JSON', `AI chưa trả về đủ prompt Google Flow ở cảnh ${start + i + 1}. Vui lòng thử lại.`);
                }
                results[start + i] = {
                    keyframePrompt,
                    veoPrompt,
                    cameraMove: String(item.cameraMove || '').trim().slice(0, 28),
                    durationHint: String(item.durationHint || '').trim().slice(0, 8)
                };
            }
            prevBatchTailPrompt = results[start + slice.length - 1]?.keyframePrompt || results[start + slice.length - 1]?.veoPrompt || prevBatchTailPrompt;
        }

        return results;
    }

    function normalizeHexColor(val) {
        const s = String(val || '').trim();
        return /^#[0-9a-f]{6}$/i.test(s) ? s : '';
    }

    function normalizeAiSceneDirection(item, fallbackText, capabilities = {}) {
        const caps = App.motionGraphics?.getCapabilities?.() || capabilities || {};
        const layoutList = Array.isArray(caps.layouts) && caps.layouts.length > 0 ? caps.layouts : [];
        const backdropList = Array.isArray(caps.backdrops) && caps.backdrops.length > 0 ? caps.backdrops : [];
        const propList = Array.isArray(caps.props) && caps.props.length > 0 ? caps.props : [];
        const actionList = Array.isArray(caps.actions) && caps.actions.length > 0 ? caps.actions : [];
        const effectList = Array.isArray(caps.effects) && caps.effects.length > 0 ? caps.effects : [];
        const castList = Array.isArray(caps.casts) && caps.casts.length > 0 ? caps.casts : [];
        const sfxOptions = Array.isArray(caps.sfxList) && caps.sfxList.length > 0 ? caps.sfxList : ['pop', 'click', 'whoosh', 'ding', 'none'];
        const screenList = Array.isArray(caps.screenTypes) && caps.screenTypes.length > 0 ? caps.screenTypes : [];
        const artList = Array.isArray(caps.artThemes) && caps.artThemes.length > 0 ? caps.artThemes : [];
        const phase2List = ['none', 'wallet_empty', 'back_pain', 'stretch_up', 'cross_mistake', 'check_win', 'shock_alert', 'money_fly'];
        const transitionList = ['cut', 'zoom-blur', 'diagonal-wipe'];
        const clampTag = (v, max = 16) => String(v || '').trim().slice(0, max);

        const pal = item?.palette && typeof item.palette === 'object' ? {
            top: normalizeHexColor(item.palette.top),
            bot: normalizeHexColor(item.palette.bot),
            floor: normalizeHexColor(item.palette.floor),
            line: normalizeHexColor(item.palette.line),
            accent: normalizeHexColor(item.palette.accent),
            wallTrim: normalizeHexColor(item.palette.wallTrim),
            dark: Boolean(item.palette.dark)
        } : null;

        const cp = item?.castProfile && typeof item.castProfile === 'object' ? {
            shirt: normalizeHexColor(item.castProfile.shirt),
            shirtShade: normalizeHexColor(item.castProfile.shirtShade),
            inner: normalizeHexColor(item.castProfile.inner),
            hair: normalizeHexColor(item.castProfile.hair),
            hairHi: normalizeHexColor(item.castProfile.hairHi),
            skin: normalizeHexColor(item.castProfile.skin),
            skinShade: normalizeHexColor(item.castProfile.skinShade),
            style: ['parted', 'top-bun', 'spiky', 'high-bun', 'short'].includes(item.castProfile.style) ? item.castProfile.style : 'parted',
            glasses: Boolean(item.castProfile.glasses),
            tie: normalizeHexColor(item.castProfile.tie) || null
        } : null;

        const w3d = item?.world3d && typeof item.world3d === 'object' ? {
            envStyle: String(item.world3d.envStyle || '').trim(),
            bgHex: normalizeHexColor(item.world3d.bgHex),
            fogHex: normalizeHexColor(item.world3d.fogHex),
            floorHex: normalizeHexColor(item.world3d.floorHex),
            rimHex: normalizeHexColor(item.world3d.rimHex),
            fillHex: normalizeHexColor(item.world3d.fillHex),
            accentHex: normalizeHexColor(item.world3d.accentHex),
            propShape: String(item.world3d.propShape || '').trim(),
            propColorHex: normalizeHexColor(item.world3d.propColorHex),
            hostSuitHex: normalizeHexColor(item.world3d.hostSuitHex),
            hostAccentHex: normalizeHexColor(item.world3d.hostAccentHex)
        } : null;

        return {
            visualSubject: String(item?.visualSubject || fallbackText || '').trim(),
            roleTag: String(item?.roleTag || '').trim().slice(0, 22),
            focusTag: String(item?.focusTag || '').trim().slice(0, 20),
            artTheme: artList.length === 0 || artList.includes(item?.artTheme) ? (item?.artTheme || '') : '',
            palette: pal && pal.top && pal.bot ? pal : null,
            castProfile: cp && cp.shirt ? cp : null,
            world3d: w3d && w3d.envStyle ? w3d : null,
            diagramData: item?.diagramData && typeof item.diagramData === 'object' ? {
                leftLabel: clampTag(item.diagramData.leftLabel),
                rightLabel: clampTag(item.diagramData.rightLabel),
                badgeA: clampTag(item.diagramData.badgeA),
                badgeB: clampTag(item.diagramData.badgeB),
                highlightNum: clampTag(item.diagramData.highlightNum)
            } : null,
            layout: layoutList.length === 0 || layoutList.includes(item?.layout) ? (item?.layout || '') : '',
            backdrop: backdropList.length === 0 || backdropList.includes(item?.backdrop) ? (item?.backdrop || '') : '',
            transition: transitionList.includes(item?.transition) ? item.transition : 'cut',
            cast: castList.length === 0 || castList.includes(item?.cast) ? (item?.cast || '') : '',
            action: actionList.length === 0 || actionList.includes(item?.action) ? (item?.action || '') : '',
            stage2Action: actionList.length === 0 || actionList.includes(item?.stage2Action) ? (item?.stage2Action || '') : '',
            screenType: screenList.length === 0 || screenList.includes(item?.screenType) ? (item?.screenType || '') : '',
            phase2Effect: phase2List.includes(item?.phase2Effect) ? item.phase2Effect : 'none',
            effect: effectList.length === 0 || effectList.includes(item?.effect) ? (item?.effect || 'sparkles') : 'sparkles',
            sfx: sfxOptions.includes(item?.sfx) ? item.sfx : 'none',
            props: Array.isArray(item?.props) ? item.props.filter((p) => propList.length === 0 || propList.includes(p)).slice(0, 3) : [],
            characterMood: ['happy', 'shocked', 'thinking', 'sleepy'].includes(item?.characterMood) ? item.characterMood : 'happy',
            stage2Mood: ['happy', 'shocked', 'thinking', 'sleepy'].includes(item?.stage2Mood) ? item.stage2Mood : '',
            crossOut: Boolean(item?.crossOut)
        };
    }

    const ALLOWED_SVG_TAGS = new Set([
        'svg', 'g', 'defs', 'lineargradient', 'radialgradient', 'stop',
        'clippath', 'mask', 'pattern', 'path', 'rect', 'circle', 'ellipse',
        'line', 'polyline', 'polygon', 'text', 'tspan', 'title', 'desc'
    ]);

    function sanitizeSvgElementTree(node) {
        if (!node || node.nodeType !== 1) return;
        const tag = String(node.tagName || '').toLowerCase();
        if (!ALLOWED_SVG_TAGS.has(tag)) {
            node.parentNode?.removeChild(node);
            return;
        }
        const attrs = Array.from(node.attributes || []);
        for (const attr of attrs) {
            const name = String(attr.name || '').toLowerCase();
            const val = String(attr.value || '');
            if (name.startsWith('on') || name === 'srcdoc') {
                node.removeAttribute(attr.name);
                continue;
            }
            if (name === 'href' || name === 'xlink:href') {
                if (!val.trim().startsWith('#')) {
                    node.removeAttribute(attr.name);
                }
                continue;
            }
            if (name === 'style' && /(?:url\s*\(|@import|expression\s*\(|javascript:)/i.test(val)) {
                node.removeAttribute(attr.name);
                continue;
            }
            if (/(?:javascript:|data\s*:\s*text\/html)/i.test(val) || /url\(\s*["']?\s*(?:https?:|javascript:)/i.test(val)) {
                node.removeAttribute(attr.name);
            }
        }
        Array.from(node.children || []).forEach((child) => sanitizeSvgElementTree(child));
    }

    function sanitizeAndWrapSvg(rawSvg, defaultViewBox = '0 0 540 960', defaultW = 540, defaultH = 960) {
        let s = String(rawSvg || '')
            .replace(/^```(?:svg|xml)?\s*/i, '')
            .replace(/```$/i, '')
            .trim();
        const match = s.match(/<svg[\s\S]*<\/svg>/i);
        if (!match) return '';
        s = match[0];

        // Escape bare ampersands so SVG XML parses cleanly before DOM sanitization
        s = s.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');

        if (typeof global.DOMParser === 'undefined' || typeof global.XMLSerializer === 'undefined') {
            return '';
        }
        try {
            const doc = new global.DOMParser().parseFromString(s, 'image/svg+xml');
            if (doc.querySelector('parsererror')) return '';
            const root = doc.documentElement;
            if (!root || String(root.tagName || '').toLowerCase() !== 'svg') return '';

            sanitizeSvgElementTree(root);
            root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
            if (!root.getAttribute('viewBox')) {
                root.setAttribute('viewBox', defaultViewBox);
            }
            // Enforce explicit pixel dimensions on root <svg> (Safari/WebKit skips relative % SVGs in canvas.drawImage)
            root.setAttribute('width', String(defaultW));
            root.setAttribute('height', String(defaultH));
            return new global.XMLSerializer().serializeToString(root);
        } catch (svgErr) {
            console.debug('SVG DOM sanitization rejected malformed input:', svgErr?.message || svgErr);
            return '';
        }
    }

    // Generate completely bespoke, 3-layer animated 2D scenes per beat (100% unique environment, foreground & twist per topic)
    async function generateLayeredAiScenes({ title, beats, tone = 'viral', onProgress = null, signal } = {}) {
        const cleanBeats = (beats || []).map((b) => String(b?.text || b || '').trim()).filter(Boolean);
        if (cleanBeats.length === 0) return [];

        const results = new Array(cleanBeats.length).fill(null);
        const missingIndices = [];
        cleanBeats.forEach((sc, idx) => {
            const key = `layered-2d-v2:${tone}:${hashString(title + '|' + idx + '|' + sc + '|' + cleanBeats.length)}`;
            if (caches.images.has(key)) {
                results[idx] = caches.images.get(key);
            } else {
                missingIndices.push(idx);
            }
        });

        let doneCount = cleanBeats.length - missingIndices.length;
        if (onProgress) onProgress(doneCount, cleanBeats.length);
        if (missingIndices.length === 0) return results;

        const artDirectives = [
            'Editorial Storybook 2D ánh sáng ấm áp, nét mực mềm & chiều sâu nhiều lớp',
            'Pop-Art Comic năng lượng cao, mảng màu tương phản mạnh & đường nét dứt khoát',
            'Atmospheric Flat Vector thiên nhiên/đô thị rộng mở với ánh nắng và bóng đổ dài',
            'Bold Bauhaus & Paper-Cutout hình khối cắt giấy xếp tầng nổi khối 3D',
            'Neon Synthwave / Cyber Clean 2D với vầng sáng phát quang & chi tiết sắc nét',
            'Cận cảnh điện ảnh (Anime Action Frame) góc nghiêng ấn tượng & tiền cảnh phóng đại'
        ];

        const validHeroMotions = ['float', 'bounce', 'slide-in', 'zoom-pop', 'tilt-swing', 'shake', 'rocket-rise'];
        const validStage2Motions = ['fly-in-right', 'drop-slam', 'orbit', 'pop-burst', 'slide-up'];
        const validCameraMoves = ['zoomIn', 'zoomOut', 'panLeft', 'panRight', 'sway'];
        const validCompositions = ['center-stage', 'split-diagonal', 'closeup-low', 'top-down-orbit', 'comic-panel', 'minimal-panoramic'];
        const validParticles = ['sparkles', 'embers', 'bubbles', 'rain', 'stars', 'confetti', 'petals', 'code', 'none'];
        const fullScriptMap = cleanBeats.map((b, i) => `${i + 1}. "${b.slice(0, 75)}"`).join('\n');

        const fetchSingleScene = async (idx) => {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const beatText = cleanBeats[idx];
            const styleGuide = artDirectives[(hashString(title) + idx * 2) % artDirectives.length];
            const forcedComposition = validCompositions[(hashString(title) + idx * 5) % validCompositions.length];

            const prompt = `Bạn là Giám đốc Mỹ thuật Hoạt Hình 2D ĐỘC BẢN. Hãy thiết kế RIÊNG cảnh ${idx + 1}/${cleanBeats.length} cho video chủ đề "${title}" (Gu: ${tone}).
TOÀN BỘ MẠCH KỊCH BẢN (để hiểu bối cảnh chung & KHÔNG vẽ trùng ý cảnh khác):
${fullScriptMap}

CẢNH BẠN PHẢI VẼ NGAY BÂY GIỜ (${idx + 1}/${cleanBeats.length}): "${beatText}"
- Bút pháp & Bảng màu RIÊNG cho chủ đề "${title}" ở cảnh này: ${styleGuide} (Lịch sử->sơn mài vàng son; Tech->neon tím lam; Ẩm thực->cam bơ ấm; Tự nhiên->xanh ngọc ánh sáng; Tài chính->ngọc lục bảo & vàng; Tâm lý->tím than dịu; Hài hước->màu Pop tươi sáng).
- TUYỆT ĐỐI KHÔNG lặp lại chi tiết, vật thể, hay bố cục của các cảnh khác!

Tách làm 3 lớp SVG tách biệt để động cơ hoạt hình cho chuyển động khớp từng âm tiết giọng nói:
1. \`bgSvg\` (viewBox="0 0 540 960", width="540", height="960"): Thế giới bối cảnh ĐẶC TRƯNG của cảnh ${idx + 1} (12-22 path sắc nét, màu có chiều sâu sáng/tối rõ rệt, KHÔNG viết chữ).
2. \`heroSvg\` (viewBox="0 0 360 360", width="360", height="360", NỀN TRONG SUỐT 100%): Nhân vật/sinh vật/hành động VẾ ĐẦU của câu nói (14-26 path màu rực rỡ, viền sắc nét, KHÔNG hình chữ nhật phủ nền, nằm gọn trong x:20..340, y:20..340).
3. \`stage2Svg\` (viewBox="0 0 320 320", width="320", height="320", NỀN TRONG SUỐT 100%): Bước ngoặt / kết quả / ẩn dụ VẾ SAU câu nói bay vào đúng lúc đổi ý (10-20 path, nằm gọn trong x:20..300, y:20..300).
- CẤM tuyệt đối <text>, <image>, <foreignObject>, <script>; ký tự "&" viết là "&amp;".
- Thông số dàn dựng:
  + compositionMode: gợi ý "${forcedComposition}" (chọn 1 trong: ${validCompositions.join(' | ')})
  + heroMotion: ${validHeroMotions.join(' | ')}
  + stage2Motion: ${validStage2Motions.join(' | ')}
  + cameraMove: ${validCameraMoves.join(' | ')}
  + particleFx: ${validParticles.join(' | ')}
  + emphasisWords: Từ khóa đắt tối đa 16 ký tự (hoặc "" nếu không cần).
  + isDarkBg: true nếu nền bgSvg tối, false nếu sáng.
  + showHost: true CHỈ nếu cảnh mở/kết cần cameo MC góc nhỏ (thường để false).`;

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'OBJECT',
                        properties: {
                            bgSvg: { type: 'STRING' },
                            heroSvg: { type: 'STRING' },
                            stage2Svg: { type: 'STRING' },
                            compositionMode: { type: 'STRING', enum: validCompositions },
                            heroMotion: { type: 'STRING', enum: validHeroMotions },
                            stage2Motion: { type: 'STRING', enum: validStage2Motions },
                            cameraMove: { type: 'STRING', enum: validCameraMoves },
                            particleFx: { type: 'STRING', enum: validParticles },
                            emphasisWords: { type: 'STRING' },
                            isDarkBg: { type: 'BOOLEAN' },
                            showHost: { type: 'BOOLEAN' }
                        },
                        required: ['bgSvg', 'heroSvg', 'stage2Svg', 'compositionMode', 'heroMotion', 'stage2Motion', 'cameraMove', 'particleFx', 'isDarkBg', 'showHost']
                    }
                }
            };

            const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 24000, maxAttempts: 2 });
            const raw = extractCandidateText(res);
            const parsed = safeExtractJsonFromText(raw);
            if (!parsed || typeof parsed !== 'object') return null;

            const cleanBg = sanitizeAndWrapSvg(parsed.bgSvg, '0 0 540 960', 540, 960);
            const cleanHero = sanitizeAndWrapSvg(parsed.heroSvg, '0 0 360 360', 360, 360);
            const cleanStage2 = sanitizeAndWrapSvg(parsed.stage2Svg, '0 0 320 320', 320, 320);
            if (!cleanBg && !cleanHero) return null;

            return {
                bgUrl: cleanBg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanBg)}` : '',
                heroUrl: cleanHero ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanHero)}` : '',
                stage2Url: cleanStage2 ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanStage2)}` : '',
                compositionMode: validCompositions.includes(parsed.compositionMode) ? parsed.compositionMode : forcedComposition,
                heroMotion: validHeroMotions.includes(parsed.heroMotion) ? parsed.heroMotion : 'float',
                stage2Motion: validStage2Motions.includes(parsed.stage2Motion) ? parsed.stage2Motion : 'pop-burst',
                cameraMove: validCameraMoves.includes(parsed.cameraMove) ? parsed.cameraMove : validCameraMoves[idx % validCameraMoves.length],
                particleFx: validParticles.includes(parsed.particleFx) ? parsed.particleFx : 'none',
                emphasisWords: String(parsed.emphasisWords || '').trim().slice(0, 18),
                isDarkBg: Boolean(parsed.isDarkBg),
                showHost: Boolean(parsed.showHost)
            };
        };

        // Process at most 8 evenly-spaced key scenes per run so long videos never trigger Free-Tier 429 storms
        let targetIndices = missingIndices;
        if (missingIndices.length > 8) {
            const picked = new Set([missingIndices[0], missingIndices[missingIndices.length - 1]]);
            const step = (missingIndices.length - 1) / 7;
            for (let k = 1; k < 7; k++) {
                picked.add(missingIndices[Math.round(k * step)]);
            }
            targetIndices = [...picked].sort((a, b) => a - b);
        }

        // Process 2 scenes concurrently per wave with fast rate-limit circuit breaker
        let rateLimitedOrStalled = false;
        let consecutiveFails = 0;
        for (let i = 0; i < targetIndices.length && !rateLimitedOrStalled; i += 2) {
            const pair = targetIndices.slice(i, i + 2);
            let pairSuccesses = 0;
            await Promise.all(
                pair.map(async (sceneIdx) => {
                    try {
                        const built = await fetchSingleScene(sceneIdx);
                        if (built) {
                            results[sceneIdx] = built;
                            const key = `layered-2d-v2:${tone}:${hashString(title + '|' + sceneIdx + '|' + cleanBeats[sceneIdx] + '|' + cleanBeats.length)}`;
                            caches.images.set(key, built);
                            pairSuccesses++;
                        }
                    } catch (err) {
                        if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                        console.warn(`Layered 2D scene ${sceneIdx + 1} skipped:`, err.message);
                        if (err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED' || err.code === 'TIMEOUT' || err.code === 'NETWORK_ERROR') {
                            rateLimitedOrStalled = true;
                        }
                    } finally {
                        doneCount++;
                        if (onProgress) onProgress(doneCount, targetIndices.length);
                    }
                })
            );
            consecutiveFails = pairSuccesses === 0 ? consecutiveFails + 1 : 0;
            if (consecutiveFails >= 2) rateLimitedOrStalled = true;
        }

        // Single retry pass ONLY when not rate-limited/stalled and <= 2 target scenes missed
        const stillMissing = rateLimitedOrStalled ? [] : targetIndices.filter((idx) => !results[idx]).slice(0, 2);
        for (const idx of stillMissing) {
            try {
                const retryBuilt = await fetchSingleScene(idx);
                if (retryBuilt) {
                    results[idx] = retryBuilt;
                    const key = `layered-2d-v2:${tone}:${hashString(title + '|' + idx + '|' + cleanBeats[idx] + '|' + cleanBeats.length)}`;
                    caches.images.set(key, retryBuilt);
                }
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                if (err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED') break;
            }
        }

        return results;
    }

    async function generateMultiBeatStoryboard({ title, beatTexts, layouts, backdrops, props, actions, effects, casts, sfxList, screenTypes, visualStyle = 'motion', signal }) {
        const cleanBeats = (beatTexts || []).map((b) => String(b || '').trim()).filter(Boolean);
        if (cleanBeats.length === 0) return null;

        const caps = App.motionGraphics?.getCapabilities?.() || {};
        const layoutList = Array.isArray(layouts) && layouts.length > 0 ? layouts : (caps.layouts || []);
        const backdropList = Array.isArray(backdrops) && backdrops.length > 0 ? backdrops : (caps.backdrops || []);
        const propList = Array.isArray(props) && props.length > 0 ? props : (caps.props || []);
        const actionList = Array.isArray(actions) && actions.length > 0 ? actions : (caps.actions || []);
        const effectList = Array.isArray(effects) && effects.length > 0 ? effects : (caps.effects || []);
        const castList = Array.isArray(casts) && casts.length > 0 ? casts : (caps.casts || []);
        const sfxOptions = Array.isArray(sfxList) && sfxList.length > 0 ? sfxList : (caps.sfxList || ['pop', 'click', 'whoosh', 'ding', 'none']);
        const screenList = Array.isArray(screenTypes) && screenTypes.length > 0 ? screenTypes : (caps.screenTypes || []);
        const artList = caps.artThemes || ['comic-pop', 'bauhaus-geo', 'paper-cutout', 'neon-grid', 'editorial-zine'];
        const phase2List = ['none', 'wallet_empty', 'back_pain', 'stretch_up', 'cross_mistake', 'check_win', 'shock_alert', 'money_fly'];
        const transitionList = ['cut', 'zoom-blur', 'diagonal-wipe'];
        const envStyles = ['orbit', 'arches', 'columns', 'meadow', 'lamp-lounge', 'ocean-orbs', 'shards', 'sunset-bokeh'];
        const prop3dShapes = ['coin', 'heart', 'prism', 'rocket', 'crystal'];
        const creativeSeed = createCreativeToken();

        return dedupedCall(`storyboard-v13:${creativeSeed}`, async () => {
            try {
                const runStoryboardBatch = async (batchBeats, startOffset, totalCount) => {
                    const numberedBeats = batchBeats.map((b, i) => `${startOffset + i + 1}. "${b}"`).join('\n');
                    const isUiMode = visualStyle === 'ui-motion';
                    const is3dMode = visualStyle === '3d-cinema';
                    const styleDirective = isUiMode
                        ? `PHONG CÁCH HIỆN ĐẠI DOT-GRID & DATA MOTION UI:
- Ưu tiên các bố cục [${(caps.uiLayouts || []).join(', ')}]. KHÔNG lặp cùng layout 2 cảnh liền nhau.
- Dùng transition="diagonal-wipe" hoặc "zoom-blur" ở các bước chuyển ý lớn.`
                        : `PHONG CÁCH ${is3dMode ? '3D CINEMA WEBGL' : 'HOẠT HÌNH 2D SÁNG TẠO'} (TỰ PHỐI MÀU, BỐI CẢNH, NHÂN VẬT & 3D THEO TỪNG CÂU LỜI THOẠI):
- Phân tích sâu cảm xúc, đồ vật, thời gian, bối cảnh thực sự trong TỪNG câu thoại để TỰ TẠO bảng màu \`palette\`, tạo hình \`castProfile\`, không gian \`world3d\` (${envStyles.join(', ')}) và phong cách \`artTheme\` thật hài hòa, đổi mới liên tục qua mỗi cảnh.
- Đổi góc máy (layout) và transition ("cut", "zoom-blur", "diagonal-wipe") liên tục: TUYỆT ĐỐI KHÔNG lặp lại cùng \`layout\`, \`props[0]\` hay \`cast\` trong 2-3 cảnh liên tiếp.`;

                    const prompt = `Bạn là Đạo diễn Mỹ Thuật 2D & 3D chuyên dựng phim ngắn hành động khớp chặt từng câu chữ lời thoại (mã sáng tạo ${creativeSeed}, KHÔNG viết câu phụ đề dài lên video).
Tiêu đề tổng thể: "${title}" (Nhóm cảnh ${startOffset + 1}–${startOffset + batchBeats.length}/${totalCount})
Danh sách ${batchBeats.length} nhịp lời thoại theo thứ tự:
${numberedBeats}

${styleDirective}

Hãy tự do sáng tạo phân cảnh ĐÚNG ${batchBeats.length} cảnh (mỗi câu nói 1 phân cảnh riêng) dựa hoàn toàn trên câu nói:
- visualSubject: Mô tả ngắn 6-14 từ vật thể/tình huống trung tâm cần vẽ minh họa.
- roleTag: Nhãn vai RẤT NGẮN 1-2 từ nếu đang đối thoại/giải thích, không cần để rỗng "".
- focusTag: Nhãn từ khóa RẤT NGẮN 1-3 từ nhấn mạnh, không cần để rỗng "".
- artTheme: Tự chọn phong cách hình họa [${artList.join(', ')}].
- palette: Object bảng màu #RRGGBB bạn tự sáng tạo theo tâm trạng câu nói ({ top, bot, floor, line, accent, wallTrim, dark }).
- castProfile: Ngoại hình/áo nhân vật hợp bối cảnh ({ shirt, shirtShade, inner, hair, hairHi, style: parted|top-bun|spiky|high-bun|short, glasses, tie }).
- world3d: Không gian 3D & ánh sáng cho WebGL ({ envStyle, bgHex, fogHex, floorHex, rimHex, fillHex, accentHex, propShape, propColorHex, hostSuitHex, hostAccentHex }).
- diagramData: Object trích xuất trực tiếp con số / nhãn 1-3 từ từ câu nói để vẽ lên biểu đồ/cân/lịch/hũ ({ leftLabel, rightLabel, badgeA, badgeB, highlightNum }, mỗi trường tối đa 16 ký tự).
- layout, backdrop, transition, cast, action, stage2Action, stage2Mood, screenType, phase2Effect, characterMood, effect, sfx, props (1-2 đạo cụ bám sát câu nói), crossOut.`;

                    const batchPayload = {
                        contents: [{ parts: [{ text: prompt }] }],
                        generationConfig: {
                            temperature: 0.95,
                            topP: 0.95,
                            responseMimeType: 'application/json',
                            responseSchema: {
                                type: 'ARRAY',
                                items: {
                                    type: 'OBJECT',
                                    properties: {
                                        visualSubject: { type: 'STRING' },
                                        roleTag: { type: 'STRING' },
                                        focusTag: { type: 'STRING' },
                                        artTheme: { type: 'STRING', enum: artList },
                                        palette: {
                                            type: 'OBJECT',
                                            properties: {
                                                top: { type: 'STRING' },
                                                bot: { type: 'STRING' },
                                                floor: { type: 'STRING' },
                                                line: { type: 'STRING' },
                                                accent: { type: 'STRING' },
                                                wallTrim: { type: 'STRING' },
                                                dark: { type: 'BOOLEAN' }
                                            }
                                        },
                                        castProfile: {
                                            type: 'OBJECT',
                                            properties: {
                                                shirt: { type: 'STRING' },
                                                shirtShade: { type: 'STRING' },
                                                inner: { type: 'STRING' },
                                                hair: { type: 'STRING' },
                                                hairHi: { type: 'STRING' },
                                                style: { type: 'STRING', enum: ['parted', 'top-bun', 'spiky', 'high-bun', 'short'] },
                                                glasses: { type: 'BOOLEAN' },
                                                tie: { type: 'STRING' }
                                            }
                                        },
                                        world3d: {
                                            type: 'OBJECT',
                                            properties: {
                                                envStyle: { type: 'STRING', enum: envStyles },
                                                bgHex: { type: 'STRING' },
                                                fogHex: { type: 'STRING' },
                                                floorHex: { type: 'STRING' },
                                                rimHex: { type: 'STRING' },
                                                fillHex: { type: 'STRING' },
                                                accentHex: { type: 'STRING' },
                                                propShape: { type: 'STRING', enum: prop3dShapes },
                                                propColorHex: { type: 'STRING' },
                                                hostSuitHex: { type: 'STRING' },
                                                hostAccentHex: { type: 'STRING' }
                                            }
                                        },
                                        diagramData: {
                                            type: 'OBJECT',
                                            properties: {
                                                leftLabel: { type: 'STRING' },
                                                rightLabel: { type: 'STRING' },
                                                badgeA: { type: 'STRING' },
                                                badgeB: { type: 'STRING' },
                                                highlightNum: { type: 'STRING' }
                                            }
                                        },
                                        layout: { type: 'STRING', enum: layoutList },
                                        backdrop: { type: 'STRING', enum: backdropList },
                                        transition: { type: 'STRING', enum: transitionList },
                                        cast: { type: 'STRING', enum: castList },
                                        action: { type: 'STRING', enum: actionList },
                                        stage2Action: { type: 'STRING', enum: actionList },
                                        screenType: { type: 'STRING', enum: screenList },
                                        phase2Effect: { type: 'STRING', enum: phase2List },
                                        effect: { type: 'STRING', enum: effectList },
                                        sfx: { type: 'STRING', enum: sfxOptions },
                                        props: { type: 'ARRAY', items: { type: 'STRING', enum: propList } },
                                        characterMood: { type: 'STRING', enum: ['happy', 'shocked', 'thinking', 'sleepy'] },
                                        stage2Mood: { type: 'STRING', enum: ['happy', 'shocked', 'thinking', 'sleepy'] },
                                        crossOut: { type: 'BOOLEAN' }
                                    },
                                    required: ['visualSubject', 'roleTag', 'focusTag', 'layout', 'backdrop', 'transition', 'cast', 'action', 'stage2Action', 'screenType', 'phase2Effect', 'effect', 'sfx', 'props', 'characterMood', 'stage2Mood', 'crossOut']
                                }
                            }
                        }
                    };

                    const res = await fetchTextWithFallback(batchPayload, { signal, timeoutMs: 55000 });
                    const raw = extractCandidateText(res);
                    const parsed = safeExtractJsonFromText(raw);
                    if (!Array.isArray(parsed) || parsed.length < batchBeats.length) {
                        throw new ApiError('INVALID_JSON', 'AI chưa trả về đủ phân cảnh storyboard cho video.');
                    }
                    return parsed.slice(0, batchBeats.length).map((item, idx) => normalizeAiSceneDirection(item, batchBeats[idx], caps));
                };

                const BATCH_LIMIT = 14;
                const combinedBoard = [];
                for (let start = 0; start < cleanBeats.length; start += BATCH_LIMIT) {
                    const batch = cleanBeats.slice(start, start + BATCH_LIMIT);
                    const batchResult = await runStoryboardBatch(batch, start, cleanBeats.length);
                    combinedBoard.push(...batchResult);
                }
                return combinedBoard;
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                throw err;
            }
        });
    }

    function extractMediaFromInteraction(json, targetType = 'audio') {
        const steps = Array.isArray(json?.steps) ? json.steps : Array.isArray(json?.outputs) ? json.outputs : [];
        for (let i = steps.length - 1; i >= 0; i--) {
            const items = Array.isArray(steps[i]?.content) ? steps[i].content : [steps[i]];
            for (const c of items) {
                if (c && c.type === targetType && c.data) {
                    const defMime = targetType === 'image' ? 'image/png' : targetType === 'video' ? 'video/mp4' : 'audio/wav';
                    return { data: c.data, mimeType: c.mime_type || c.mimeType || defMime };
                }
            }
        }
        const convenienceMap = {
            audio: json?.output_audio,
            image: json?.output_image,
            video: json?.output_video
        };
        const conv = convenienceMap[targetType];
        if (conv?.data) {
            const defMime = targetType === 'image' ? 'image/png' : targetType === 'video' ? 'video/mp4' : 'audio/wav';
            return { data: conv.data, mimeType: conv.mime_type || conv.mimeType || defMime };
        }
        return null;
    }

    function extractAudioFromInteraction(json) {
        return extractMediaFromInteraction(json, 'audio');
    }

    async function callGeminiInteractions(interBody, { signal, apiKeyOverride, timeoutMs = 45000, maxNetworkRetries = 1, retryOnTimeout = false } = {}) {
        const apiKey = apiKeyOverride !== undefined ? String(apiKeyOverride).trim() : getApiKey();
        const proxyUrl = getProxyUrl();
        const viaSameOrigin = shouldUseSameOriginProxy(apiKey);
        if (!apiKey && !proxyUrl && !viaSameOrigin) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key hoặc Proxy URL.');
        }
        const interUrl = (proxyUrl || viaSameOrigin)
            ? buildGeminiUrl('interactions', apiKey)
            : (GEMINI_INTERACTIONS_URL || 'https://generativelanguage.googleapis.com/v1beta/interactions');
        const effectiveTimeout = Number(timeoutMs) || 45000;
        // Omit deprecated Api-Revision custom header so browser CORS preflight never rejects it
        const headers = buildGeminiHeaders(apiKey, {}, Boolean(proxyUrl || viaSameOrigin));

        const res = await scheduleTask(async () => {
            for (let attempt = 0; attempt <= maxNetworkRetries; attempt++) {
                if (signal && signal.aborted) {
                    throw new DOMException('Aborted', 'AbortError');
                }
                try {
                    return await fetchWithTimeout(
                        interUrl,
                        {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(interBody)
                        },
                        effectiveTimeout,
                        signal
                    );
                } catch (networkErr) {
                    if (networkErr.name === 'AbortError') throw networkErr;
                    if (networkErr.code === 'TIMEOUT') {
                        if (!retryOnTimeout || attempt >= maxNetworkRetries) throw networkErr;
                        await sleep(500, signal);
                        continue;
                    }
                    if (attempt >= maxNetworkRetries) {
                        throw new ApiError(
                            'NETWORK_ERROR',
                            'Không thể kết nối tới Gemini Interactions API (lỗi mạng, CORS/VPN hoặc file phản hồi quá lớn). Hãy kiểm tra mạng hoặc cấu hình Proxy URL.'
                        );
                    }
                    await sleep(800 * Math.pow(2, attempt), signal);
                }
            }
        }, signal);

        if (res.ok) {
            return await readJsonWithTimeout(res, Math.max(30000, effectiveTimeout));
        }

        const errJson = await readJsonWithTimeout(res, 6000).catch(() => ({}));
        const errMsg = errJson?.error?.message || `Interactions HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403 || /api.?key/i.test(errMsg)) {
            throw new ApiError(
                'INVALID_API_KEY',
                viaSameOrigin
                    ? 'Chưa cài GEMINI_API_KEY trên Vercel (hoặc nhập Gemini API Key trong tab Brand Kit & Key).'
                    : (errMsg || 'API Key không hợp lệ.'),
                res.status
            );
        }
        if (res.status === 429 && /limit:\s*0|PerDay|daily|billing/i.test(errMsg)) {
            throw new ApiError('QUOTA_EXHAUSTED', `${errMsg} (Model này yêu cầu Claim $10/tháng AI Pro & bật Billing Tier 1 trong Google AI Studio).`, 429);
        }
        if (res.status === 429) {
            throw new ApiError('RATE_LIMITED', errMsg, 429);
        }
        throw new ApiError(res.status >= 400 && res.status < 500 ? 'BAD_REQUEST' : 'SERVER_ERROR', errMsg, res.status);
    }

    async function fetchExtendedVoices({ signal } = {}) {
        const apiKey = getApiKey();
        const proxyUrl = getProxyUrl();
        const viaSameOrigin = shouldUseSameOriginProxy(apiKey);
        if (!apiKey && !proxyUrl && !viaSameOrigin) return [];
        try {
            const url = buildGeminiUrl('voices', apiKey);
            const headers = buildGeminiHeaders(apiKey, {}, Boolean(proxyUrl || viaSameOrigin));
            delete headers['Content-Type'];
            const res = await fetchWithTimeout(url, { method: 'GET', headers }, 10000, signal);
            if (!res.ok) return [];
            const data = await readJsonWithTimeout(res, 8000);
            return Array.isArray(data?.voices) ? data.voices : [];
        } catch (_) {
            return [];
        }
    }

    async function callTtsAudioEndpoint(targetModel, transcriptText, voice, { style = '', signal, timeoutMs } = {}) {
        if (!hasGeminiAuth()) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key. Hãy bấm "Cài API Key" để dán key.');
        }
        const effectiveTimeout = Number(timeoutMs) || 45000;
        const isGemini38Tts = /gemini-3\.8-.*tts/i.test(targetModel);

        // Gemini 3.8 TTS official Interactions API (/v1beta/interactions) with speech_metadata
        if (isGemini38Tts) {
            try {
                const textBlock = { type: 'text', text: transcriptText };
                if (style) {
                    textBlock.annotations = [{ type: 'speech_metadata', style }];
                }
                const interBody = {
                    model: targetModel,
                    input: [
                        {
                            type: 'user_input',
                            content: [textBlock]
                        }
                    ],
                    response_format: { type: 'audio' },
                    generation_config: {
                        speech_config: [{ voice }]
                    }
                };
                const data = await callGeminiInteractions(interBody, { signal, timeoutMs: effectiveTimeout });
                const audioObj = extractMediaFromInteraction(data, 'audio');
                if (audioObj?.data) {
                    return { buffer: base64ToArrayBuffer(audioObj.data), mimeType: audioObj.mimeType };
                }
            } catch (interErr) {
                if (interErr?.name === 'AbortError' || interErr?.code === 'INVALID_API_KEY' || interErr?.code === 'QUOTA_EXHAUSTED') {
                    throw interErr;
                }
            }
        }

        // Standard v1beta generateContent fallback / 2.5 & 3.1 TTS
        const payload = {
            contents: [{ parts: [{ text: transcriptText }] }],
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: { voiceName: voice }
                    }
                }
            }
        };
        const result = await fetchGeminiWithRetry(targetModel, payload, { signal, timeoutMs: effectiveTimeout });
        const part = result?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (part?.inlineData?.data) {
            return {
                buffer: base64ToArrayBuffer(part.inlineData.data),
                mimeType: part.inlineData.mimeType || 'audio/wav'
            };
        }
        throw new ApiError('EMPTY_AUDIO', `Model ${targetModel} không trả về dữ liệu âm thanh.`);
    }

    // Native Gemini 3.8 Multi-Speaker TTS via Interactions API (1 call for multiple speakers + delivery style)
    async function fetchMultiSpeakerTtsPcm({ turns = [], speakers = [], ttsModel, signal } = {}) {
        const cleanTurns = (Array.isArray(turns) ? turns : [])
            .map((t) => ({
                text: String(t?.text || '').trim(),
                speaker: String(t?.speaker || 'narrator').trim(),
                style: String(t?.style || '').trim()
            }))
            .filter((t) => t.text);
        if (cleanTurns.length === 0) return { buffer: null, mimeType: 'audio/wav', errorReason: '' };
        const targetModel = ttsModel || MODELS.TTS;
        const speakerSig = (speakers || []).map((s) => `${s.speaker}=${s.voice}`).join(',');
        const turnSig = cleanTurns.map((t) => `${t.speaker}:${t.style}:${t.text}`).join('|');
        const cacheKey = `tts-ms-v1:${targetModel}:${speakerSig}:${hashString(turnSig)}`;

        if (caches.ttsPcm.has(cacheKey)) {
            const hit = caches.ttsPcm.get(cacheKey);
            return { buffer: hit?.buffer || hit, mimeType: hit?.mimeType || 'audio/wav', fromCache: true };
        }

        return dedupedCall(cacheKey, async () => {
            const idbHit = await App.idbCache?.get?.(cacheKey).catch(() => null);
            if (idbHit?.buffer) {
                caches.ttsPcm.set(cacheKey, idbHit);
                return { buffer: idbHit.buffer, mimeType: idbHit.mimeType || 'audio/wav', fromCache: true };
            }
            try {
                const interBody = {
                    model: targetModel,
                    input: [
                        {
                            type: 'user_input',
                            content: cleanTurns.map((t) => ({
                                type: 'text',
                                text: t.text,
                                annotations: [
                                    {
                                        type: 'speech_metadata',
                                        speaker: t.speaker,
                                        ...(t.style ? { style: t.style } : {})
                                    }
                                ]
                            }))
                        }
                    ],
                    response_format: { type: 'audio' },
                    generation_config: {
                        speech_config: { speakers }
                    }
                };
                const data = await callGeminiInteractions(interBody, { signal, timeoutMs: 65000 });
                const audioObj = extractMediaFromInteraction(data, 'audio');
                if (audioObj?.data) {
                    const rec = { buffer: base64ToArrayBuffer(audioObj.data), mimeType: audioObj.mimeType };
                    caches.ttsPcm.set(cacheKey, rec);
                    App.idbCache?.set?.(cacheKey, rec).catch(() => {});
                    return { buffer: rec.buffer, mimeType: rec.mimeType, fromCache: false };
                }
                return { buffer: null, errorReason: 'Không có audio trong phản hồi multi-speaker.' };
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                return { buffer: null, errorReason: err.message };
            }
        });
    }

    async function fetchSceneTtsPcm({ text, voiceName, ttsModel, signal }) {
        const cleanText = String(text || '').trim();
        const voice = voiceName || 'Aoede';
        const targetModel = ttsModel || MODELS.TTS;
        const cacheKey = `tts:${targetModel}:${voice}:${hashString(cleanText)}`;

        if (caches.ttsPcm.has(cacheKey)) {
            const hit = caches.ttsPcm.get(cacheKey);
            return {
                buffer: hit?.buffer || hit,
                mimeType: hit?.mimeType || 'audio/wav',
                fromCache: true,
                rateLimited: false
            };
        }

        return dedupedCall(cacheKey, async () => {
            const idbHit = await App.idbCache?.get?.(cacheKey).catch(() => null);
            if (idbHit && (idbHit.byteLength > 64 || idbHit.buffer?.byteLength > 64)) {
                caches.ttsPcm.set(cacheKey, idbHit);
                return {
                    buffer: idbHit?.buffer || idbHit,
                    mimeType: idbHit?.mimeType || 'audio/wav',
                    fromCache: true,
                    rateLimited: false
                };
            }
            try {
                const resAudio = await callTtsAudioEndpoint(targetModel, cleanText, voice, { signal, timeoutMs: 35000 });
                const rec = { buffer: resAudio.buffer, mimeType: resAudio.mimeType };
                caches.ttsPcm.set(cacheKey, rec);
                App.idbCache?.set?.(cacheKey, rec).catch(() => {});
                return { buffer: resAudio.buffer, mimeType: resAudio.mimeType, fromCache: false, rateLimited: false };
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                const isRateLimited = err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED' || err.status === 429;
                console.warn('TTS error:', err.message);
                return { buffer: null, fromCache: false, rateLimited: isRateLimited, errorReason: err.message };
            }
        });
    }

    // Generate the ENTIRE script in 1 single TTS API call for short scripts, or automatic cohesive chunks for long-form multi-minute scripts
    async function fetchCombinedTtsPcm({ texts, voiceName, ttsModel, timeoutMs, signal }) {
        const cleanTexts = (texts || [])
            .map((t) => String(t || '').trim())
            .filter(Boolean);
        if (cleanTexts.length === 0) return { buffer: null, fromCache: false, rateLimited: false };

        const voice = voiceName || 'Aoede';
        const targetModel = ttsModel || MODELS.TTS;
        const cacheKey = `tts-batch-v2:${targetModel}:${voice}:${hashString(cleanTexts.join('|'))}`;

        if (caches.ttsPcm.has(cacheKey)) {
            const cached = caches.ttsPcm.get(cacheKey);
            return {
                buffer: cached?.buffer || cached,
                mimeType: cached?.mimeType || 'audio/wav',
                fromCache: true,
                rateLimited: false
            };
        }

        return dedupedCall(cacheKey, async () => {
            const idbHit = await App.idbCache?.get?.(cacheKey).catch(() => null);
            if (idbHit?.buffer) {
                caches.ttsPcm.set(cacheKey, idbHit);
                return { buffer: idbHit.buffer, mimeType: idbHit.mimeType || 'audio/wav', fromCache: true, rateLimited: false };
            }
            try {
                const formattedBody = cleanTexts
                    .map((t) => (/[.!?…]$/.test(t) ? t : `${t}.`))
                    .join('\n\n');

                const resAudio = await callTtsAudioEndpoint(targetModel, formattedBody, voice, {
                    signal,
                    timeoutMs: Number(timeoutMs) || 55000
                });
                const rec = { buffer: resAudio.buffer, mimeType: resAudio.mimeType };
                caches.ttsPcm.set(cacheKey, rec);
                App.idbCache?.set?.(cacheKey, rec).catch(() => {});
                return { buffer: resAudio.buffer, mimeType: resAudio.mimeType, fromCache: false, rateLimited: false };
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                const isQuotaExhausted = err.code === 'QUOTA_EXHAUSTED';
                const isRateLimited = isQuotaExhausted || err.code === 'RATE_LIMITED' || err.status === 429;
                console.warn('Combined TTS failed:', err.message);
                return { buffer: null, fromCache: false, rateLimited: isRateLimited, quotaExhausted: isQuotaExhausted, errorReason: err.message };
            }
            return { buffer: null, fromCache: false, rateLimited: false, quotaExhausted: false };
        });
    }

    // Cohesive chunked TTS for multi-minute scripts keeping identical voice & zero gaps across all chunks
    async function fetchCombinedTtsChunks({ texts, voiceName, ttsModel, onProgress = null, signal } = {}) {
        const cleanTexts = (texts || []).map((t) => String(t || '').trim()).filter(Boolean);
        if (cleanTexts.length === 0) return { chunks: [], errorReason: '', rateLimited: false };

        const MAX_CHUNK_BEATS = 16;
        const MAX_CHUNK_CHARS = 1750;
        const groups = [];
        let curStart = 0;
        while (curStart < cleanTexts.length) {
            let charSum = 0;
            let curEnd = curStart;
            while (curEnd < cleanTexts.length && curEnd - curStart < MAX_CHUNK_BEATS) {
                const nextLen = cleanTexts[curEnd].length + 2;
                if (curEnd > curStart && charSum + nextLen > MAX_CHUNK_CHARS) break;
                charSum += nextLen;
                curEnd++;
            }
            groups.push({ startIdx: curStart, endIdx: curEnd, texts: cleanTexts.slice(curStart, curEnd) });
            curStart = curEnd;
        }

        const primaryModel = ttsModel || MODELS.TTS;
        const altModel = primaryModel === MODELS.TTS_PRO ? MODELS.TTS : MODELS.TTS_PRO;
        const chunks = [];
        let lastError = '';
        let anyRateLimited = false;
        let hitRemoteCall = false;

        for (let i = 0; i < groups.length; i++) {
            if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const g = groups[i];
            if (onProgress) onProgress(i + 1, groups.length);
            if (hitRemoteCall) {
                await sleep(1100, signal);
            }

            let res = await fetchCombinedTtsPcm({
                texts: g.texts,
                voiceName,
                ttsModel: primaryModel,
                timeoutMs: 65000,
                signal
            });
            if (!res?.fromCache) hitRemoteCall = true;

            // 1. Recover transient 429 / drop via cooldown + retry or alternate TTS model
            if (!res?.buffer && !res?.quotaExhausted) {
                if (res?.rateLimited) {
                    await sleep(3200, signal);
                    res = await fetchCombinedTtsPcm({
                        texts: g.texts,
                        voiceName,
                        ttsModel: altModel,
                        timeoutMs: 65000,
                        signal
                    });
                } else {
                    await sleep(900, signal);
                    res = await fetchCombinedTtsPcm({
                        texts: g.texts,
                        voiceName,
                        ttsModel: primaryModel,
                        timeoutMs: 65000,
                        signal
                    });
                }
            } else if (!res?.buffer && res?.quotaExhausted && altModel !== primaryModel) {
                res = await fetchCombinedTtsPcm({
                    texts: g.texts,
                    voiceName,
                    ttsModel: altModel,
                    timeoutMs: 65000,
                    signal
                });
            }

            // 2. If REST TTS quota exhausted or dropped chunk, recover seamlessly via Gemini 4 Live WebSocket
            if (!res?.buffer && typeof global.WebSocket === 'function') {
                try {
                    const combinedParagraph = g.texts
                        .map((t) => (/[.!?…]$/.test(t) ? t : `${t}.`))
                        .join(' ');
                    const liveFallback = await fetchBatchLiveTtsPcm({
                        texts: [combinedParagraph],
                        voiceName,
                        model: MODELS.LIVE_4 || 'gemini-4-live',
                        signal
                    });
                    if (liveFallback?.buffers?.[0]) {
                        res = {
                            buffer: liveFallback.buffers[0],
                            mimeType: liveFallback.mimeTypes?.[0] || 'audio/pcm;rate=24000',
                            fromCache: false,
                            rateLimited: false
                        };
                    }
                } catch (liveErr) {
                    if (liveErr?.name === 'AbortError') throw liveErr;
                }
            }

            if (res?.errorReason && !res?.buffer) lastError = res.errorReason;
            if (res?.rateLimited && !res?.buffer) anyRateLimited = true;
            chunks.push({
                startIdx: g.startIdx,
                endIdx: g.endIdx,
                texts: g.texts,
                buffer: res?.buffer || null,
                mimeType: res?.mimeType || 'audio/wav'
            });
        }
        return { chunks, errorReason: lastError, rateLimited: anyRateLimited };
    }

    function parseDataUrlParts(dataUrl) {
        const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/i);
        if (!m) return null;
        return { mime_type: m[1], data: m[2] };
    }

    async function fetchSceneImageDataUrl({ promptText, aspectRatio = '', imageSize = '1K', referenceImageDataUrls = [], useGrounding = false, signal }) {
        const safeRatio = ['9:16', '4:5', '1:1', '16:9'].includes(aspectRatio)
            ? aspectRatio
            : App.mediaEngine?.getAspectRatioSpec?.()?.key || '9:16';
        const refList = (Array.isArray(referenceImageDataUrls) ? referenceImageDataUrls : []).map(parseDataUrlParts).filter(Boolean).slice(0, 3);
        const refHash = refList.length > 0 ? `:${hashString(refList.map((r) => r.data.slice(0, 64)).join('|'))}` : '';
        const cacheKey = `img-v2:${safeRatio}:${imageSize}:${useGrounding ? 'g' : 'ng'}${refHash}:${hashString(promptText)}`;
        if (caches.images.has(cacheKey)) {
            return { dataUrl: caches.images.get(cacheKey), fromCache: true, rateLimited: false };
        }

        return dedupedCall(cacheKey, async () => {
            const idbImg = await App.idbCache?.get?.(cacheKey).catch(() => null);
            if (typeof idbImg === 'string' && idbImg.startsWith('data:')) {
                caches.images.set(cacheKey, idbImg);
                return { dataUrl: idbImg, fromCache: true, rateLimited: false };
            }
            const modelsToTry = [MODELS.IMAGE_PRIMARY, MODELS.IMAGE_FALLBACK];
            let lastImgErr = null;

            for (const modelName of modelsToTry) {
                if (signal && signal.aborted) {
                    throw new DOMException('Aborted', 'AbortError');
                }
                // 1. Official Interactions API for Nano Banana 2.1 & 3.1 Flash Lite Image
                try {
                    const inputPayload = refList.length > 0
                        ? [...refList.map((r) => ({ type: 'image', data: r.data, mime_type: r.mime_type })), { type: 'text', text: promptText }]
                        : promptText;
                    const interBody = {
                        model: modelName,
                        input: inputPayload,
                        response_format: {
                            type: 'image',
                            aspect_ratio: safeRatio,
                            ...(modelName === MODELS.IMAGE_PRIMARY ? { image_size: imageSize || '1K' } : {})
                        },
                        ...(useGrounding && modelName === MODELS.IMAGE_PRIMARY ? { tools: [{ type: 'google_search' }] } : {})
                    };
                    const interRes = await callGeminiInteractions(interBody, { signal, timeoutMs: 55000 });
                    const imgObj = extractMediaFromInteraction(interRes, 'image');
                    if (imgObj?.data) {
                        const dataUrl = `data:${imgObj.mimeType};base64,${imgObj.data}`;
                        caches.images.set(cacheKey, dataUrl);
                        App.idbCache?.set?.(cacheKey, dataUrl).catch(() => {});
                        return { dataUrl, fromCache: false, rateLimited: false, model: modelName };
                    }
                } catch (interErr) {
                    if (interErr.name === 'AbortError' || interErr.code === 'INVALID_API_KEY') throw interErr;
                    lastImgErr = interErr;
                    if (interErr.code === 'QUOTA_EXHAUSTED') {
                        console.warn(`Image model ${modelName} quota/billing:`, interErr.message);
                        continue;
                    }
                }

                // 2. Legacy generateContent fallback (only for non-quota endpoint mismatches)
                try {
                    const payload = {
                        contents: [{ role: 'user', parts: [{ text: promptText }] }],
                        generationConfig: {
                            responseModalities: ['IMAGE'],
                            ...(modelName === MODELS.IMAGE_PRIMARY ? { imageConfig: { aspectRatio: safeRatio } } : {})
                        }
                    };
                    const result = await fetchGeminiWithRetry(modelName, payload, { signal, timeoutMs: 45000 });
                    const part = result?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
                    if (part?.inlineData?.data) {
                        const dataUrl = `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
                        caches.images.set(cacheKey, dataUrl);
                        App.idbCache?.set?.(cacheKey, dataUrl).catch(() => {});
                        return { dataUrl, fromCache: false, rateLimited: false, model: modelName };
                    }
                } catch (err) {
                    if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                    lastImgErr = err;
                    console.warn(`Image model ${modelName} fallback error:`, err.message);
                }
            }
            if (lastImgErr) {
                throw new ApiError(
                    lastImgErr.code || 'IMAGE_ERROR',
                    lastImgErr.message || 'Model tạo ảnh Nano Banana yêu cầu Paid Tier (Billing) trên Google AI Studio.',
                    lastImgErr.status || 429
                );
            }
            throw new ApiError('IMAGE_ERROR', 'AI không trả về dữ liệu hình ảnh.');
        });
    }

    // Direct Video Generation via Gemini Omni 1.2 Flash (/v1beta/interactions)
    async function generateOmniVideoClip({ promptText, aspectRatio = '9:16', durationSec = 5, resolution = '720p', referenceImageDataUrl = '', signal } = {}) {
        const cleanPrompt = String(promptText || '').trim();
        if (!cleanPrompt) throw new ApiError('EMPTY_PROMPT', 'Thiếu mô tả cảnh để tạo video Omni.');
        const omniRatio = aspectRatio === '16:9' ? '16:9' : '9:16';
        const clampedSec = Math.max(3, Math.min(8, Math.round(Number(durationSec) || 5)));
        const safeRes = ['360p', '720p', '1080p'].includes(resolution) ? resolution : '720p';
        const refImg = parseDataUrlParts(referenceImageDataUrl);
        const cacheKey = `omni-vid-v2:${omniRatio}:${clampedSec}s:${safeRes}:${refImg ? hashString(refImg.data.slice(0, 64)) : 't2v'}:${hashString(cleanPrompt)}`;

        if (caches.images.has(cacheKey)) {
            return { dataUrl: caches.images.get(cacheKey), fromCache: true };
        }

        return dedupedCall(cacheKey, async () => {
            const idbVid = await App.idbCache?.get?.(cacheKey).catch(() => null);
            if (typeof idbVid === 'string' && idbVid.startsWith('data:')) {
                caches.images.set(cacheKey, idbVid);
                return { dataUrl: idbVid, fromCache: true };
            }
            const inputPayload = refImg
                ? [{ type: 'image', data: refImg.data, mime_type: refImg.mime_type }, { type: 'text', text: cleanPrompt }]
                : cleanPrompt;

            const requestOmni = (resMode, durSec) =>
                callGeminiInteractions(
                    {
                        model: MODELS.VIDEO_OMNI || 'gemini-omni-1.2-flash',
                        input: inputPayload,
                        response_format: {
                            type: 'video',
                            aspect_ratio: omniRatio,
                            duration: `${durSec}s`,
                            resolution: resMode
                        }
                    },
                    { signal, timeoutMs: 95000, maxNetworkRetries: 1, retryOnTimeout: false }
                );

            let data;
            try {
                data = await requestOmni(safeRes, clampedSec);
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY' || err.code === 'QUOTA_EXHAUSTED') {
                    throw err;
                }
                // Retry once at lighter 360p / 4s if 720p payload dropped or timed out over HTTP
                if (err.code === 'NETWORK_ERROR' || err.code === 'TIMEOUT' || err.status >= 500) {
                    data = await requestOmni('360p', Math.min(clampedSec, 4));
                } else {
                    throw err;
                }
            }

            const vidObj = extractMediaFromInteraction(data, 'video');
            if (!vidObj?.data) {
                throw new ApiError('VIDEO_ERROR', 'Gemini Omni không trả về dữ liệu video.');
            }
            const dataUrl = `data:${vidObj.mimeType};base64,${vidObj.data}`;
            caches.images.set(cacheKey, dataUrl);
            App.idbCache?.set?.(cacheKey, dataUrl).catch(() => {});
            return { dataUrl, fromCache: false };
        });
    }

    // Royalty-free Background Music Generation via Lyria 4 / Lyria 3 Clip (/v1beta/interactions)
    async function generateLyriaMusic({ promptText, fullSong = false, signal } = {}) {
        const cleanPrompt = String(promptText || '').trim();
        if (!cleanPrompt) throw new ApiError('EMPTY_PROMPT', 'Thiếu mô tả nhạc nền.');
        const targetModel = fullSong ? (MODELS.MUSIC_FULL || 'lyria-4') : (MODELS.MUSIC_CLIP || 'lyria-3-clip-preview');
        const cacheKey = `lyria-v2:${targetModel}:${hashString(cleanPrompt)}`;

        if (caches.ttsPcm.has(cacheKey)) {
            const hit = caches.ttsPcm.get(cacheKey);
            return { buffer: hit.buffer, mimeType: hit.mimeType, fromCache: true };
        }

        return dedupedCall(cacheKey, async () => {
            const idbHit = await App.idbCache?.get?.(cacheKey).catch(() => null);
            if (idbHit?.buffer) {
                caches.ttsPcm.set(cacheKey, idbHit);
                return { buffer: idbHit.buffer, mimeType: idbHit.mimeType || 'audio/mpeg', fromCache: true };
            }
            const interBody = {
                model: targetModel,
                input: cleanPrompt,
                ...(fullSong ? { response_format: { type: 'audio', mime_type: 'audio/wav' } } : {})
            };
            const data = await callGeminiInteractions(interBody, { signal, timeoutMs: 90000 });
            const audObj = extractMediaFromInteraction(data, 'audio');
            if (!audObj?.data) {
                throw new ApiError('MUSIC_ERROR', 'Lyria không trả về dữ liệu âm thanh.');
            }
            const rec = { buffer: base64ToArrayBuffer(audObj.data), mimeType: audObj.mimeType };
            caches.ttsPcm.set(cacheKey, rec);
            App.idbCache?.set?.(cacheKey, rec).catch(() => {});
            return { buffer: rec.buffer, mimeType: rec.mimeType, fromCache: false };
        });
    }

    // Live API WebSocket Voice Synthesis (Unlimited RPD on Gemini 3.8 Live / 2.5 Native Audio)
    function concatUint8Arrays(arrays) {
        let total = 0;
        for (const a of arrays) total += a.byteLength;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const a of arrays) {
            out.set(a, offset);
            offset += a.byteLength;
        }
        return out.buffer;
    }

    async function fetchLiveSessionChunk({ texts, voiceName, model, onChunkDone, signal }) {
        const apiKey = getApiKey();
        if (!apiKey) {
            throw new ApiError('INVALID_API_KEY', 'Gemini Live WebSocket cần Gemini API Key (hoặc chuyển Engine giọng sang Gemini TTS Flash-Lite / Pro khi dùng Proxy).');
        }
        const count = texts.length;
        const buffers = new Array(count).fill(null);
        const mimeTypes = new Array(count).fill('audio/pcm;rate=24000');
        if (typeof global.WebSocket !== 'function') {
            return { buffers, mimeTypes, errorReason: 'Môi trường hiện tại không hỗ trợ WebSocket Live.' };
        }
        const wsUrl = `${GEMINI_LIVE_WS_URL}?key=${encodeURIComponent(apiKey)}`;

        return new Promise((resolve, reject) => {
            if (signal && signal.aborted) {
                reject(new DOMException('Aborted', 'AbortError'));
                return;
            }

            let ws = null;
            let settled = false;
            let setupDone = false;
            let awaitingTurn = false;
            let queuePos = 0;
            let turnChunks = [];
            let turnMimeType = 'audio/pcm;rate=24000';
            let turnTimer = null;
            let setupTimer = null;

            const cleanup = () => {
                if (setupTimer) {
                    clearTimeout(setupTimer);
                    setupTimer = null;
                }
                if (turnTimer) {
                    clearTimeout(turnTimer);
                    turnTimer = null;
                }
                if (signal) signal.removeEventListener('abort', onAbort);
                if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
                    try {
                        ws.close(1000, 'Done');
                    } catch (_) {}
                }
            };

            const finishWithError = (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            };

            const finishSuccess = () => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve({ buffers, mimeTypes, errorReason: '' });
            };

            const onAbort = () => {
                finishWithError(new DOMException('Aborted', 'AbortError'));
            };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });

            const sendNextScene = () => {
                if (settled) return;
                if (queuePos >= count) {
                    finishSuccess();
                    return;
                }

                const idx = queuePos;
                turnChunks = [];
                turnMimeType = 'audio/pcm;rate=24000';
                awaitingTurn = true;

                if (turnTimer) clearTimeout(turnTimer);
                turnTimer = setTimeout(() => {
                    awaitingTurn = false;
                    if (buffers.some(Boolean)) {
                        settled = true;
                        cleanup();
                        resolve({ buffers, mimeTypes, errorReason: `Cảnh ${idx + 1} quá thời gian chờ.` });
                        return;
                    }
                    finishWithError(new ApiError('TIMEOUT', `Gemini Live phản hồi quá lâu ở cảnh ${idx + 1}.`));
                }, 25000);

                ws.send(
                    JSON.stringify({
                        clientContent: {
                            turns: [
                                {
                                    role: 'user',
                                    parts: [
                                        {
                                            text: `Đọc to nguyên văn đúng 1 lần, giữ tốc độ 1.0x đều đặn:\n${texts[idx]}`
                                        }
                                    ]
                                }
                            ],
                            turnComplete: true
                        }
                    })
                );
            };

            try {
                ws = new WebSocket(wsUrl);
            } catch (e) {
                finishWithError(new ApiError('WS_ERROR', 'Không thể mở kết nối WebSocket tới Gemini Live API.'));
                return;
            }

            setupTimer = setTimeout(() => {
                if (!setupDone) {
                    finishWithError(new ApiError('TIMEOUT', 'Kết nối Gemini Live WebSocket quá thời gian chờ.'));
                }
            }, 15000);

            ws.onopen = () => {
                ws.send(
                    JSON.stringify({
                        setup: {
                            model: `models/${model}`,
                            generationConfig: {
                                responseModalities: ['AUDIO'],
                                speechConfig: {
                                    voiceConfig: {
                                        prebuiltVoiceConfig: {
                                            voiceName
                                        }
                                    }
                                }
                            },
                            systemInstruction: {
                                parts: [
                                    {
                                        text: `Bạn là MỘT phát thanh viên tiếng Việt chuyên nghiệp (mã giọng: ${voiceName}). BẮT BUỘC giữ CÙNG MỘT NHỊP ĐỘ ĐỀU ĐẶN (1.0x), CAO ĐỘ VÀ ÂM LƯỢNG ỔN ĐỊNH qua từng câu — TUYỆT ĐỐI KHÔNG đọc lúc nhanh lúc chậm, không nuốt chữ, không đổi giọng, không thêm lời bình luận. Nhận câu nào chỉ đọc chính xác nguyên văn đúng 1 lần.`
                                    }
                                ]
                            }
                        }
                    })
                );
            };

            ws.onmessage = async (event) => {
                if (settled) return;
                let rawText = '';
                try {
                    rawText = typeof event.data === 'string' ? event.data : await event.data.text();
                } catch (_) {
                    return;
                }

                let msg;
                try {
                    msg = JSON.parse(rawText);
                } catch (_) {
                    return;
                }

                if (msg.error) {
                    clearTimeout(setupTimer);
                    finishWithError(new ApiError('LIVE_ERROR', msg.error.message || 'Lỗi từ Gemini Live API.'));
                    return;
                }

                if (msg.setupComplete !== undefined && !setupDone) {
                    setupDone = true;
                    clearTimeout(setupTimer);
                    sendNextScene();
                    return;
                }

                if (!awaitingTurn) return;

                const sc = msg.serverContent;
                if (sc?.modelTurn?.parts) {
                    for (const part of sc.modelTurn.parts) {
                        if (part.inlineData?.data) {
                            if (part.inlineData.mimeType) {
                                turnMimeType = part.inlineData.mimeType;
                            }
                            const buf = base64ToArrayBuffer(part.inlineData.data);
                            turnChunks.push(new Uint8Array(buf));
                        }
                    }
                }

                const turnDone = Boolean(sc?.turnComplete) || (msg.interactionStatus === 'IDLE' && turnChunks.length > 0);
                if (turnDone) {
                    awaitingTurn = false;
                    if (turnTimer) {
                        clearTimeout(turnTimer);
                        turnTimer = null;
                    }
                    const idx = queuePos;
                    if (turnChunks.length > 0) {
                        const combined = concatUint8Arrays(turnChunks);
                        turnChunks = [];
                        if (combined.byteLength >= 2400) {
                            buffers[idx] = combined;
                            mimeTypes[idx] = turnMimeType;
                            if (onChunkDone) onChunkDone(idx, combined, turnMimeType);
                        }
                    }
                    queuePos++;
                    sendNextScene();
                }
            };

            ws.onerror = () => {
                clearTimeout(setupTimer);
                if (buffers.some(Boolean)) {
                    if (!settled) {
                        settled = true;
                        cleanup();
                        resolve({ buffers, mimeTypes, errorReason: `Kết nối Live API bị gián đoạn (${model}).` });
                    }
                    return;
                }
                finishWithError(new ApiError('WS_ERROR', `Lỗi kết nối Live API (${model}).`));
            };

            ws.onclose = (ev) => {
                clearTimeout(setupTimer);
                if (!settled) {
                    if (buffers.some(Boolean) && queuePos < count) {
                        settled = true;
                        cleanup();
                        resolve({ buffers, mimeTypes, errorReason: ev.reason || 'Kết nối Live API bị ngắt giữa chừng.' });
                    } else if (!setupDone) {
                        const reason = ev.reason || `WebSocket đóng (mã ${ev.code}) — có thể do thiếu API Key hoặc model không hỗ trợ.`;
                        finishWithError(new ApiError('WS_CLOSED', reason));
                    } else if (queuePos < count) {
                        finishWithError(new ApiError('WS_CLOSED', ev.reason || 'Kết nối Live API bị ngắt giữa chừng.'));
                    } else {
                        finishSuccess();
                    }
                }
            };
        });
    }

    async function fetchBatchLiveTtsPcm({ texts, voiceName, model, onSceneDone, signal }) {
        const cleanTexts = (texts || []).map((t) => String(t || '').trim()).filter(Boolean);
        if (cleanTexts.length === 0) return { buffers: [], mimeTypes: [], errorReason: '' };
        const voice = voiceName || 'Aoede';
        const liveModel = model || MODELS.LIVE_4 || 'gemini-4-live';

        const results = new Array(cleanTexts.length).fill(null);
        const resultMimeTypes = new Array(cleanTexts.length).fill('audio/pcm;rate=24000');
        const missingIndices = [];

        for (let i = 0; i < cleanTexts.length; i++) {
            const cacheKey = `live-v2:${liveModel}:${voice}:${hashString(cleanTexts[i])}`;
            let hit = caches.ttsPcm.get(cacheKey);
            if (!hit) {
                hit = await App.idbCache?.get?.(cacheKey).catch(() => null);
                if (hit) caches.ttsPcm.set(cacheKey, hit);
            }
            if (hit) {
                results[i] = hit?.buffer || hit;
                resultMimeTypes[i] = hit?.mimeType || 'audio/pcm;rate=24000';
                if (onSceneDone) onSceneDone(i, results[i], true);
            } else {
                missingIndices.push(i);
            }
        }

        if (missingIndices.length === 0) {
            return { buffers: results, mimeTypes: resultMimeTypes, errorReason: '' };
        }

        // Keep WebSocket sessions cohesive (up to 6 chapters) to minimize speaker shifts across reconnects
        const MAX_TURNS_PER_SESSION = 6;
        let lastError = '';
        const liveCandidates = [liveModel];
        if (MODELS.LIVE_4 && !liveCandidates.includes(MODELS.LIVE_4)) {
            liveCandidates.push(MODELS.LIVE_4);
        }

        for (let offset = 0; offset < missingIndices.length; offset += MAX_TURNS_PER_SESSION) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const chunkIdxList = missingIndices.slice(offset, offset + MAX_TURNS_PER_SESSION);
            const chunkTexts = chunkIdxList.map((idx) => cleanTexts[idx]);
            let sessionOk = false;

            for (const candidateLive of liveCandidates) {
                try {
                    const sessionRes = await fetchLiveSessionChunk({
                        texts: chunkTexts,
                        voiceName: voice,
                        model: candidateLive,
                        signal,
                        onChunkDone: (localIdx, buf, mimeType) => {
                            const globalIdx = chunkIdxList[localIdx];
                            results[globalIdx] = buf;
                            resultMimeTypes[globalIdx] = mimeType || 'audio/pcm;rate=24000';
                            const cacheKey = `live-v2:${liveModel}:${voice}:${hashString(cleanTexts[globalIdx])}`;
                            const rec = {
                                buffer: ArrayBuffer.isView(buf) ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf,
                                mimeType: resultMimeTypes[globalIdx]
                            };
                            caches.ttsPcm.set(cacheKey, rec);
                            App.idbCache?.set?.(cacheKey, rec).catch(() => {});
                            if (onSceneDone) onSceneDone(globalIdx, rec.buffer, false);
                        }
                    });
                    if (sessionRes.errorReason) lastError = sessionRes.errorReason;
                    if (sessionRes.buffers.some(Boolean)) {
                        sessionOk = true;
                        break;
                    }
                } catch (wsErr) {
                    if (wsErr?.name === 'AbortError' || wsErr?.code === 'INVALID_API_KEY') throw wsErr;
                    lastError = wsErr?.message || `Lỗi Live API (${candidateLive})`;
                }
            }
            if (!sessionOk && !results.some(Boolean)) {
                throw new ApiError('LIVE_ERROR', lastError || 'Không thể kết nối Gemini Live API.');
            }
        }

        return { buffers: results, mimeTypes: resultMimeTypes, errorReason: lastError };
    }

    async function generateMultiPlatformCaptions({
        title = '',
        scenes = [],
        tone = 'viral',
        signal
    } = {}) {
        const cleanTitle = String(title || '').trim();
        const cleanScenes = (Array.isArray(scenes) ? scenes : []).map((s) => String(s || '').trim()).filter(Boolean);
        const creativeSeed = createCreativeToken();
        const brandProf = App.brandKit?.getActiveProfile?.();
        const brandNote = brandProf && brandProf.id !== 'generic-creator'
            ? `Kênh "${brandProf.channelName}" (Slogan: "${brandProf.tagline}").`
            : '';

        const prompt = `Bạn là Social Media Strategist tối ưu bài đăng đa nền tảng cho video ngắn (mã ${creativeSeed}). ${brandNote}
Tiêu đề gốc: "${cleanTitle}"
Lời thoại tóm tắt:
${cleanScenes.map((s, i) => `${i + 1}. ${s}`).join('\n')}

Hãy tạo 3 phiên bản tối ưu riêng cho từng nền tảng:
1. "tiktok": Tiêu đề/hook ngắn giật mắt (<120 ký tự), caption gợi comment + 5 hashtag TikTok VN.
2. "reels": Caption kể chuyện gần gũi cho Facebook Reels (2-3 câu + CTA lưu/chia sẻ) + 5 hashtag.
3. "shorts": Tiêu đề YouTube Shorts SEO (<80 ký tự) + mô tả ngắn + #Shorts và 4 tag liên quan.`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: 0.98,
                topP: 0.95,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        tiktok: {
                            type: 'OBJECT',
                            properties: {
                                title: { type: 'STRING' },
                                caption: { type: 'STRING' },
                                hashtags: { type: 'STRING' }
                            },
                            required: ['title', 'caption', 'hashtags']
                        },
                        reels: {
                            type: 'OBJECT',
                            properties: {
                                title: { type: 'STRING' },
                                caption: { type: 'STRING' },
                                hashtags: { type: 'STRING' }
                            },
                            required: ['title', 'caption', 'hashtags']
                        },
                        shorts: {
                            type: 'OBJECT',
                            properties: {
                                title: { type: 'STRING' },
                                caption: { type: 'STRING' },
                                hashtags: { type: 'STRING' }
                            },
                            required: ['title', 'caption', 'hashtags']
                        }
                    },
                    required: ['tiktok', 'reels', 'shorts']
                }
            }
        };
        const res = await fetchTextWithFallback(payload, { signal });
        const raw = extractCandidateText(res);
        const parsed = safeExtractJsonFromText(raw);
        if (!parsed?.tiktok || !parsed?.reels || !parsed?.shorts) {
            throw new ApiError('INVALID_JSON', 'AI chưa trả về đủ phiên bản đa nền tảng.');
        }
        return parsed;
    }

    function safeExtractJsonFromText(rawText) {
        const raw = String(rawText || '').trim();
        if (!raw) return null;
        const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
        try {
            return JSON.parse(cleaned);
        } catch (_) {
            const arrMatch = cleaned.match(/\[[\s\S]*\]/);
            if (arrMatch) {
                try {
                    return JSON.parse(arrMatch[0]);
                } catch (__) {}
            }
            const objMatch = cleaned.match(/\{[\s\S]*\}/);
            if (objMatch) {
                try {
                    return JSON.parse(objMatch[0]);
                } catch (__) {}
            }
        }
        return null;
    }

    function quickLocalPolicyScan(rawText) {
        const text = String(rawText || '').trim();
        if (!text) return { status: 'safe', flags: [] };

        const rules = [
            {
                rx: /chữa (?:khỏi|dứt điểm|tận gốc|bách bệnh)|thần dược|cam kết khỏi 100%|bác sĩ giấu/i,
                msg: 'Khẳng định công dụng y tế tuyệt đối ("chữa dứt điểm / 100%") dễ bị quét hạn chế quảng cáo & sai sự thật y khoa.'
            },
            {
                rx: /cam kết lãi|x\d+ tài khoản|làm giàu sau 1 đêm|thu nhập thụ động 100%|không (?:có )?rủi ro|lãi suất \d{2,}%/i,
                msg: 'Nội dung hứa hẹn lợi nhuận / tài chính phi thực tế dễ vi phạm chính sách lừa đảo tài chính.'
            },
            {
                rx: /tag (?:ngay )?\d+ người|không (?:follow|chia sẻ|share) sẽ|nhấn (?:vào )?link nhận tiền|chuyển khoản nhận quà/i,
                msg: 'Dụ tương tác (engagement bait) hoặc điều hướng link quà tặng dễ bị bóp reach / hạn chế phân phối.'
            },
            {
                rx: /chấn động cả nước|100% sự thật bị che|9\d[.,]\d+% (?:người|chuyên gia|bác sĩ)|tuyệt mật chưa ai biết/i,
                msg: 'Giật tít hoặc trích dẫn số liệu % quá chính xác không nguồn dễ bị gắn cờ tin sai lệch.'
            }
        ];

        const flags = [];
        rules.forEach((r) => {
            const m = text.match(r.rx);
            if (m) flags.push(`${r.msg} ("${m[0]}")`);
        });
        return {
            status: flags.length >= 2 ? 'risk' : flags.length === 1 ? 'caution' : 'safe',
            flags
        };
    }

    function stripHtmlToPlain(htmlStr) {
        return String(htmlStr || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/gi, "'")
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function pickCategoryFromNewsText(text, niche = 'all') {
        const lower = String(text || '').toLowerCase();
        if (niche === 'tech' || /\bai\b|công nghệ|chip|phần mềm|bảo mật|mạng/.test(lower)) return 'career';
        if (niche === 'finance' || /lừa đảo|cảnh báo|ngân hàng|otp|tiêu dùng|giá vàng|lương/.test(lower)) return /lừa đảo|cảnh báo/.test(lower) ? 'warning' : 'finance';
        if (niche === 'health' || /sức khỏe|ngủ|dinh dưỡng|bác sĩ|y tế/.test(lower)) return 'reminder';
        if (niche === 'comedy' || /hài|cười|dở khóc|tình huống/.test(lower)) return 'humor';
        if (niche === 'office' || /văn phòng|lương|việc làm|nhân sự|công sở|sếp/.test(lower)) return 'office';
        return 'lifehack';
    }

    async function fetchPublicRssTrends({ niche = 'all', customQuery = '', signal } = {}) {
        const gnewsMap = {
            all: [
                'https://news.google.com/rss?hl=vi&gl=VN&ceid=VN:vi',
                'https://news.google.com/rss/search?q=ng%C6%B0%E1%BB%9Di+vi%E1%BB%87t+%E1%BB%9F+n%C6%B0%E1%BB%9Bc+ngo%C3%A0i+ki%E1%BB%81u+b%C3%A0o+m%E1%BB%9Bi+nh%E1%BA%A5t&hl=vi&gl=VN&ceid=VN:vi',
                'https://news.google.com/rss/search?q=tin+n%C3%B3ng+%C4%91%E1%BB%9Di+s%E1%BB%91ng+x%C3%A3+h%E1%BB%99i+vi%E1%BB%87t+nam+h%C3%B4m+nay&hl=vi&gl=VN&ceid=VN:vi'
            ],
            overseas: [
                'https://news.google.com/rss/search?q=ng%C6%B0%E1%BB%9Di+vi%E1%BB%87t+%E1%BB%9F+n%C6%B0%E1%BB%9Bc+ngo%C3%A0i+ki%E1%BB%81u+b%C3%A0o+du+h%E1%BB%8Dc+sinh&hl=vi&gl=VN&ceid=VN:vi',
                'https://news.google.com/rss/search?q=c%E1%BB%99ng+%C4%91%E1%BB%93ng+ng%C6%B0%E1%BB%9Di+vi%E1%BB%87t+t%E1%BA%A1i+m%E1%BB%B9+nh%E1%BA%ADt+h%C3%A0n+%C3%BAc+ch%C3%A2u+%C3%A2u&hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/the-gioi.rss'
            ],
            life: [
                'https://news.google.com/rss/search?q=%C4%91%E1%BB%9Di+s%E1%BB%91ng+gia+%C4%91%C3%ACnh+m%E1%BA%B9o+v%E1%BA%B7t+vi%E1%BB%87t+nam&hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/doi-song.rss'
            ],
            finance: [
                'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/kinh-doanh.rss'
            ],
            health: [
                'https://news.google.com/rss/headlines/section/topic/HEALTH?hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/suc-khoe.rss'
            ],
            tech: [
                'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/so-hoa.rss'
            ],
            mind: [
                'https://news.google.com/rss/search?q=t%C3%A2m+l%C3%BD+k%E1%BB%B9+n%C4%83ng+s%E1%BB%91ng+gi%E1%BB%9Bi+tr%E1%BA%BB&hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/tam-su.rss'
            ],
            comedy: [
                'https://news.google.com/rss/search?q=xu+h%C6%B0%E1%BB%9Bng+c%E1%BB%99ng+%C4%91%E1%BB%93ng+m%E1%BA%A1ng+vi%E1%BB%87t+nam+h%C3%B4m+nay&hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/cuoi.rss'
            ],
            science: [
                'https://news.google.com/rss/headlines/section/topic/SCIENCE?hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/khoa-hoc.rss'
            ],
            office: [
                'https://news.google.com/rss/search?q=c%C3%B4ng+s%E1%BB%9F+vi%E1%BB%87c+l%C3%A0m+nh%C3%A2n+s%E1%BB%B1+l%C6%B0%C6%A1ng+th%C6%B0%E1%BB%9Fng&hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/giao-duc.rss'
            ],
            social: [
                'https://news.google.com/rss/search?q=xu+h%C6%B0%E1%BB%9Bng+vi%E1%BB%87t+nam+h%C3%B4m+nay&hl=vi&gl=VN&ceid=VN:vi',
                'https://vnexpress.net/rss/doi-song.rss'
            ]
        };

        const rawPool = [...(gnewsMap[niche] || gnewsMap.all), 'https://vnexpress.net/rss/tin-moi-nhat.rss'];
        if (customQuery && String(customQuery).trim()) {
            rawPool.unshift(`https://news.google.com/rss/search?q=${encodeURIComponent(String(customQuery).trim())}&hl=vi&gl=VN&ceid=VN:vi`);
        }
        const uniqueFeeds = [...new Set(rawPool)];
        const startOffset = rssRotationCursor % uniqueFeeds.length;
        rssRotationCursor = (rssRotationCursor + 1) % 10000;
        const feedUrls = [...uniqueFeeds.slice(startOffset), ...uniqueFeeds.slice(0, startOffset)];

        const collected = [];
        const batchSeen = new Set();

        const pushFreshItems = (list) => {
            const sorted = [...list].sort((a, b) => (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0));
            for (const x of sorted) {
                const sig = normalizeTopicSignature(x.rawTitle);
                if (!sig || batchSeen.has(sig) || isTopicSeen(x.rawTitle, x.url)) continue;
                batchSeen.add(sig);
                collected.push(x);
                if (collected.length >= 6) break;
            }
        };

        for (const rssUrl of feedUrls) {
            if (collected.length >= 5) break;
            // 1. Primary CORS JSON bridge
            try {
                const apiUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rssUrl)}`;
                const res = await fetchWithTimeout(apiUrl, { method: 'GET' }, 7000, signal);
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data?.items) && data.items.length > 0) {
                        const cleanItems = data.items
                            .map((it) => {
                                const rawTitle = stripHtmlToPlain(it.title || '');
                                const parts = rawTitle.split(/\s+[-–]\s+/);
                                const cleanTitle = parts.length > 1 ? parts.slice(0, -1).join(' - ').trim() : rawTitle;
                                const publisher = parts.length > 1 ? parts[parts.length - 1].trim() : 'Báo chí Việt Nam';
                                const desc = stripHtmlToPlain(it.description || it.content || '');
                                return {
                                    rawTitle: cleanTitle,
                                    publisher,
                                    desc: desc && desc !== cleanTitle ? desc : cleanTitle,
                                    url: String(it.link || '').trim(),
                                    pubDate: String(it.pubDate || '').trim()
                                };
                            })
                            .filter((x) => x.rawTitle && quickLocalPolicyScan(`${x.rawTitle} ${x.desc}`).status === 'safe');
                        pushFreshItems(cleanItems);
                        if (collected.length >= 5) return collected.slice(0, 5);
                        continue;
                    }
                }
            } catch (err) {
                if (err.name === 'AbortError') throw err;
            }

            // 2. XML CORS fallback via allorigins
            if (typeof global.DOMParser !== 'undefined') {
                try {
                    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(rssUrl)}`;
                    const res = await fetchWithTimeout(proxyUrl, { method: 'GET' }, 7000, signal);
                    if (res.ok) {
                        const xmlText = await res.text();
                        const doc = new global.DOMParser().parseFromString(xmlText, 'text/xml');
                        const nodes = Array.from(doc.querySelectorAll('item')).slice(0, 15);
                        const parsed = nodes
                            .map((node) => {
                                const rawTitle = stripHtmlToPlain(node.querySelector('title')?.textContent || '');
                                const parts = rawTitle.split(/\s+[-–]\s+/);
                                const cleanTitle = parts.length > 1 ? parts.slice(0, -1).join(' - ').trim() : rawTitle;
                                const publisher = parts.length > 1 ? parts[parts.length - 1].trim() : 'VnExpress / Google News';
                                const desc = stripHtmlToPlain(node.querySelector('description')?.textContent || '');
                                const link = stripHtmlToPlain(node.querySelector('link')?.textContent || '');
                                return {
                                    rawTitle: cleanTitle,
                                    publisher,
                                    desc: desc || cleanTitle,
                                    url: link,
                                    pubDate: stripHtmlToPlain(node.querySelector('pubDate')?.textContent || '')
                                };
                            })
                            .filter((x) => x.rawTitle && quickLocalPolicyScan(`${x.rawTitle} ${x.desc}`).status === 'safe');
                        pushFreshItems(parsed);
                        if (collected.length >= 5) return collected.slice(0, 5);
                    }
                } catch (err) {
                    if (err.name === 'AbortError') throw err;
                }
            }
        }
        return collected.slice(0, 5);
    }

    async function fetchDailyTrendsAndNews({ niche = 'all', topicLabel = '', customQuery = '', forceRefresh = true, signal } = {}) {
        const now = new Date();
        const todayIso = now.toISOString().slice(0, 10);
        const todayDisplay = now.toLocaleDateString('vi-VN', {
            weekday: 'long',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });

        const nicheMap = {
            all: 'mọi chủ đề đời sống, xã hội, mẹo hay, câu chuyện hot và xu hướng đang được quan tâm nhất tại Việt Nam VÀ trong cộng đồng người Việt ở nước ngoài hôm nay',
            overseas: 'đời sống cộng đồng người Việt tại nước ngoài, kiều bào, du học sinh và người Việt làm việc tại Mỹ, Nhật, Hàn, Úc, châu Âu, Đài Loan mới nhất hôm nay',
            life: 'đời sống gia đình, chi tiêu sinh hoạt, nhà cửa, nuôi dạy con và mẹo sống thực tế mới nhất của người Việt trong nước lẫn nước ngoài',
            finance: 'tài chính cá nhân, giá cả tiêu dùng, ngân hàng, kiều hối, cảnh báo lừa đảo mới và cách quản lý tiền bạc tại Việt Nam & kiều bào hôm nay',
            health: 'sức khỏe đời sống, dinh dưỡng, giấc ngủ, cảnh báo y tế và thói quen sống khỏe được người Việt quan tâm mới nhất',
            tech: 'công nghệ mới, AI ứng dụng đời sống, bảo mật lừa đảo mạng và tiện ích số nổi bật tại Việt Nam & quốc tế hôm nay',
            mind: 'tâm lý học đời thường, kỹ năng giao tiếp, vượt qua trì hoãn, nỗi niềm xa quê và chữa lành của người Việt trẻ',
            comedy: 'chuyện hài hước đời thường, tình huống dở khóc dở cười của người Việt trong nước & hải ngoại, trend mạng xã hội mới nhất',
            science: 'khám phá khoa học, lịch sử thú vị, giả định bất ngờ và hiện tượng tự nhiên/cơ thể người mới công bố',
            office: 'chuyện công sở, nhân sự, tìm việc, lương thưởng tại Việt Nam & môi trường làm việc quốc tế của người Việt',
            social: 'trend sáng tạo nội dung, văn hóa công sở, nghề nghiệp và kỹ năng sống người Việt tại Việt Nam & nước ngoài'
        };
        const focusTopic = String(topicLabel || customQuery || nicheMap[niche] || nicheMap.all).trim();
        const creativeSeed = createCreativeToken();
        const antiRepeat = buildAntiRepeatClause();
        const dedupKey = `daily-trends:${todayIso}:${niche}:${hashString(focusTopic)}:${forceRefresh ? creativeSeed : 'latest'}`;

        const prompt = `Hôm nay là ${todayDisplay} (ngày ${todayIso}, phiên ${creativeSeed}).
Hãy sử dụng Google Search để tìm ĐÚNG 5 tin tức, câu chuyện hoặc chủ đề cuộc sống CÓ THẬT, MỚI NHẤT & ĐANG ĐƯỢC QUAN TÂM NHẤT trong ngày/tuần này về: "${focusTopic}".
ƯU TIÊN HÀNG ĐẦU: các sự việc, xu hướng, câu chuyện đời sống tại Việt Nam VÀ cộng đồng người Việt Nam ở nước ngoài (kiều bào, du học sinh, lao động Việt tại Mỹ, Nhật, Hàn, Úc, châu Âu...). Nếu phù hợp, hãy kết hợp cả tin nóng trong nước lẫn góc nhìn/chuyện thật từ cộng đồng người Việt hải ngoại.
TUYỆT ĐỐI KHÔNG bịa đặt sự kiện hay số liệu; chỉ đưa sự việc/xu hướng có thật được báo chí hoặc nguồn uy tín công bố và an toàn với Chính sách Facebook Reels / TikTok / YouTube Shorts.${antiRepeat}

Trả về DUY NHẤT 1 mảng JSON hợp lệ (không giải thích thêm) gồm 5 phần tử, mỗi phần tử có đúng các trường:
- "title": Tiêu đề ý tưởng video/bài viết ngắn gọn, thu hút, đúng sự thật.
- "category": Chọn đúng 1 trong ["office", "career", "finance", "humor", "lifehack", "warning", "reminder", "music", "vlog", "bts"].
- "factSummary": Tóm tắt ngắn 1-2 câu thông tin mới/sự thật cốt lõi (có bối cảnh thực tế).
- "sourceNote": Tên nguồn báo chí / tổ chức phát hành tin từ kết quả tìm kiếm.
- "hook": Câu mở đầu 3 giây đầu tự nhiên, có lời chào nhanh + gây tò mò (KHÔNG bịa số liệu).
- "scenes": Mảng 5-6 câu lời thoại ngắn (10-18 từ/câu) sẵn sàng dựng clip: Cảnh 1 mở bằng lời chào + Hook 3s; các cảnh giữa diễn giải sát ngữ cảnh; Cảnh cuối phải có câu hỏi kéo bình luận + kêu gọi Follow kênh + lời tạm biệt.
- "hashtags": 4-5 hashtag tiếng Việt không dấu.`;

        const trySearchPayload = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.96, topP: 0.95 },
            tools: [{ googleSearch: {} }]
        };

        return dedupedCall(dedupKey, async () => {
            const hasGemini = hasGeminiAuth();
            const hasAnyAi = hasGemini || Boolean(getOpenAiKey());

            // Path 1: Gemini Google Search Grounding (always real-time, topic-targeted, tries up to 2 Gemini models)
            if (hasGemini) {
                const discovered = caches.modelsByKey.get(hashString(`${getApiKey()}|${getProxyUrl()}|fast`)) || [];
                const searchCandidates = [...new Set([
                    lastActiveTextModel && /gemini/i.test(lastActiveTextModel) ? lastActiveTextModel : null,
                    ...discovered.filter((m) => /^gemini-/i.test(m)).slice(0, 3),
                    MODELS.TEXT,
                    MODELS.TEXT_PRO,
                    'gemini-3.1-flash-lite'
                ].filter((m) => Boolean(m) && !exhaustedModels.has(m)))]
                    .sort((a, b) => (isModelCoolingDown(a) ? 1 : 0) - (isModelCoolingDown(b) ? 1 : 0))
                    .slice(0, 3);

                for (const searchModel of searchCandidates) {
                    try {
                        const res = await fetchGeminiWithRetry(searchModel, trySearchPayload, {
                            signal,
                            timeoutMs: 28000,
                            retryOnTimeout: false
                        });
                        const cand = res?.candidates?.[0];
                        const rawText = cand?.content?.parts?.map((p) => p.text || '').join('\n') || '';
                        const parsed = safeExtractJsonFromText(rawText);
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            const chunks = cand?.groundingMetadata?.groundingChunks || [];
                            const webSources = [];
                            const seenUrls = new Set();
                            chunks.forEach((ch) => {
                                const uri = ch?.web?.uri;
                                const st = ch?.web?.title;
                                if (uri && !seenUrls.has(uri)) {
                                    seenUrls.add(uri);
                                    webSources.push({ title: String(st || uri).slice(0, 65), url: uri });
                                }
                            });

                            const batchSeenTitles = new Set();
                            const normalized = parsed
                                .slice(0, 6)
                                .map((item, idx) => ({
                                    id: `trend-${todayIso}-${niche}-${Date.now()}-${idx}`,
                                    dateDisplay: todayDisplay,
                                    title: String(item.title || '').trim(),
                                    category: String(item.category || 'lifehack').trim(),
                                    factSummary: String(item.factSummary || '').trim(),
                                    sourceNote: String(item.sourceNote || 'Tổng hợp Google Search').trim(),
                                    hook: String(item.hook || '').trim(),
                                    scenes: Array.isArray(item.scenes) ? item.scenes.map((s) => String(s || '').trim()).filter(Boolean) : [],
                                    hashtags: String(item.hashtags || '#tinnong #reelsvn #xuhuong').trim(),
                                    sources: webSources.slice(0, 4),
                                    grounded: true,
                                    sourceType: 'gemini-search'
                                }))
                                .filter((x) => {
                                    if (!x.title || x.scenes.length < 2) return false;
                                    const sig = normalizeTopicSignature(x.title);
                                    if (!sig || batchSeenTitles.has(sig) || isTopicSeen(x.title)) return false;
                                    batchSeenTitles.add(sig);
                                    return true;
                                });

                            if (normalized.length > 0) {
                                lastActiveTextModel = searchModel;
                                recordCreativeItems([
                                    ...normalized.map((x) => x.title),
                                    ...webSources.map((s) => s.url)
                                ]);
                                return { dateDisplay: todayDisplay, items: normalized, grounded: true, sourceType: 'gemini-search', focusTopic };
                            }
                        }
                    } catch (err) {
                        if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                        if (err.code === 'QUOTA_EXHAUSTED') exhaustedModels.add(searchModel);
                        else if (err.code === 'RATE_LIMITED') markModelRateLimited(searchModel, 62000);
                        console.warn(`Daily trends grounding on ${searchModel} failed:`, err.message);
                    }
                }
            }

            // Path 2: Live Real-Time RSS News (VnExpress / Google News VN) -> optional AI script adaptation
            const rssItems = await fetchPublicRssTrends({ niche, customQuery: customQuery || topicLabel, signal });
            if (rssItems.length > 0) {
                if (hasAnyAi) {
                    try {
                        const rssDigest = rssItems
                            .slice(0, 5)
                            .map((r, i) => `${i + 1}. Tiêu đề: "${r.rawTitle}" | Nguồn: ${r.publisher} | Ngày: ${r.pubDate || 'Mới nhất'} | Tóm tắt: "${r.desc}"`)
                            .join('\n');
                        const formatPrompt = `Hôm nay là ${todayDisplay}. Dưới đây là ${Math.min(5, rssItems.length)} tin tức MỚI NHẤT CÓ THẬT vừa lấy trực tiếp từ báo chí (chủ đề "${focusTopic}"):
${rssDigest}

${CREATOR_ETHICS_AND_POLICY_RULE}${antiRepeat}
Hãy chuyển thể CHÍNH XÁC từng bản tin trên thành ${Math.min(5, rssItems.length)} ý tưởng kịch bản video/bài đăng trung thực (KHÔNG bịa thêm số liệu ngoài bản tin) dạng mảng JSON gồm:
- "title", "category" (1 trong [office, career, finance, humor, lifehack, warning, reminder, music, vlog, bts]), "factSummary", "sourceNote", "hook", "scenes" (mảng 5 câu thoại ngắn 10-16 từ), "hashtags".`;

                        const textPayload = {
                            contents: [{ parts: [{ text: formatPrompt }] }],
                            generationConfig: { temperature: 0.9, topP: 0.95, responseMimeType: 'application/json' }
                        };
                        const aiRes = await fetchTextWithFallback(textPayload, { signal, maxAttempts: 2 });
                        const aiRaw = extractCandidateText(aiRes) || '';
                        const aiParsed = safeExtractJsonFromText(aiRaw);
                        if (Array.isArray(aiParsed) && aiParsed.length > 0) {
                            const formattedItems = aiParsed.slice(0, rssItems.length).map((item, idx) => {
                                const srcItem = rssItems[idx] || rssItems[0];
                                return {
                                    id: `trend-rss-ai-${todayIso}-${niche}-${Date.now()}-${idx}`,
                                    dateDisplay: todayDisplay,
                                    title: String(item.title || srcItem.rawTitle).trim(),
                                    category: String(item.category || pickCategoryFromNewsText(srcItem.rawTitle, niche)).trim(),
                                    factSummary: String(item.factSummary || srcItem.desc).trim(),
                                    sourceNote: String(item.sourceNote || srcItem.publisher).trim(),
                                    hook: String(item.hook || srcItem.rawTitle).trim(),
                                    scenes: Array.isArray(item.scenes) && item.scenes.length >= 2
                                        ? item.scenes.map((s) => String(s || '').trim()).filter(Boolean)
                                        : [srcItem.rawTitle, srcItem.desc].filter(Boolean),
                                    hashtags: String(item.hashtags || '').trim(),
                                    sources: /^https?:\/\//i.test(srcItem.url) ? [{ title: srcItem.publisher || 'Bài viết gốc', url: srcItem.url }] : [],
                                    grounded: true,
                                    sourceType: 'rss-ai'
                                };
                            });
                            recordCreativeItems([
                                ...formattedItems.map((x) => x.title),
                                ...rssItems.map((r) => r.rawTitle),
                                ...rssItems.map((r) => r.url)
                            ]);
                            return { dateDisplay: todayDisplay, items: formattedItems, grounded: true, sourceType: 'rss-ai', focusTopic };
                        }
                    } catch (aiErr) {
                        if (aiErr.name === 'AbortError' || aiErr.code === 'INVALID_API_KEY') throw aiErr;
                        console.warn('AI adaptation of live RSS failed, surfacing raw real RSS headlines:', aiErr.message);
                    }
                }

                // Pure real-time RSS output (100% live news, zero fake/mock, works even before API Key setup)
                const rawLiveItems = rssItems.map((srcItem, idx) => ({
                    id: `trend-rss-live-${todayIso}-${niche}-${Date.now()}-${idx}`,
                    dateDisplay: todayDisplay,
                    title: srcItem.rawTitle,
                    category: pickCategoryFromNewsText(srcItem.rawTitle, niche),
                    factSummary: srcItem.desc,
                    sourceNote: `${srcItem.publisher}${srcItem.pubDate ? ' · ' + srcItem.pubDate.slice(0, 16) : ''}`,
                    hook: srcItem.rawTitle,
                    scenes: [],
                    hashtags: '#tinnong #doisong #xuhuong #reelsvn',
                    sources: /^https?:\/\//i.test(srcItem.url) ? [{ title: srcItem.publisher || 'Nguồn báo chí', url: srcItem.url }] : [],
                    grounded: true,
                    sourceType: 'rss-live'
                }));
                recordCreativeItems([
                    ...rssItems.map((r) => r.rawTitle),
                    ...rssItems.map((r) => r.url)
                ]);
                return { dateDisplay: todayDisplay, items: rawLiveItems, grounded: true, sourceType: 'rss-live', focusTopic };
            }

            throw new ApiError(
                'SERVER_ERROR',
                hasAnyAi
                    ? 'Không còn tin mới chưa trùng hoặc mạng đang chặn nguồn tin/Google Search. Thử chọn chủ đề khác hoặc kiểm tra mạng!'
                    : 'Chưa kết nối được nguồn tin báo chí trực tiếp lúc này. Kiểm tra mạng hoặc cài API Key để dùng Google Search Grounding.'
            );
        });
    }

    async function auditScriptPolicyAndFacts({ title = '', scenes = [], signal } = {}) {
        const cleanScenes = (scenes || []).map((s) => String(s || '').trim()).filter(Boolean);
        const combined = [title, ...cleanScenes].filter(Boolean).join('\n');
        const localScan = quickLocalPolicyScan(combined);

        const prompt = `Bạn là Chuyên gia Kiểm Duyệt Chính Sách Nền Tảng (Facebook Reels / TikTok / YouTube Shorts Trust & Safety) và Kiểm Chứng Sự Thật (Fact-Checker).
Hãy rà soát kịch bản video ngắn sau:
Tiêu đề: "${title}"
Các cảnh lời thoại:
${cleanScenes.map((s, i) => `${i + 1}. "${s}"`).join('\n')}

TIÊU CHÍ ĐÁNH GIÁ NGHIÊM NGẶT:
1. Thông tin sai sự thật / Tin giả: Có bịa đặt con số %, nghiên cứu khoa học không nguồn, cam kết y tế ("chữa khỏi 100%") hay hứa hẹn tài chính ảo không?
2. Vi phạm Chính sách Cộng đồng & Kiếm tiền: Có dụ tương tác spam (engagement bait), ngôn từ công kích/xúc phạm, thông tin gây hoang mang không căn cứ hay từ khóa nhạy cảm bị bóp reach không?
3. Đề xuất bản sửa: Viết lại nhẹ nhàng các câu có rủi ro thành văn phong trung thực, khách quan, an toàn kiếm tiền 100% mà vẫn giữ nguyên thông điệp & sức hút cho creator.

Trả về JSON object có đúng các trường:
- status: "safe" (90-100 điểm), "caution" (65-89 điểm), hoặc "risk" (<65 điểm).
- score: số nguyên 0..100.
- summary: Nhận xét tổng quan 1 câu ngắn gọn.
- flags: Mảng cảnh báo cụ thể (nếu an toàn trả mảng rỗng []).
- factCheckNotes: Mảng 1-3 lưu ý kiểm chứng / dẫn nguồn (hoặc gợi ý cách diễn đạt trung thực).
- improvedScenes: Mảng ĐÚNG ${cleanScenes.length} câu lời thoại ĐÃ ĐƯỢC CHỈNH AN TOÀN CHÍNH SÁCH (nếu câu nào đã an toàn thì giữ nguyên).`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        status: { type: 'STRING', enum: ['safe', 'caution', 'risk'] },
                        score: { type: 'INTEGER' },
                        summary: { type: 'STRING' },
                        flags: { type: 'ARRAY', items: { type: 'STRING' } },
                        factCheckNotes: { type: 'ARRAY', items: { type: 'STRING' } },
                        improvedScenes: { type: 'ARRAY', items: { type: 'STRING' } }
                    },
                    required: ['status', 'score', 'summary', 'flags', 'factCheckNotes', 'improvedScenes']
                }
            }
        };

        const res = await fetchTextWithFallback(payload, { signal, tier: 'quality' });
        const raw = extractCandidateText(res);
        const parsed = safeExtractJsonFromText(raw);
        if (!parsed) {
            throw new ApiError('INVALID_JSON', 'AI chưa trả về báo cáo kiểm duyệt hợp lệ. Vui lòng thử lại.');
        }
        return {
            status: ['safe', 'caution', 'risk'].includes(parsed.status) ? parsed.status : 'safe',
            score: Math.max(0, Math.min(100, Number(parsed.score) || 90)),
            summary: String(parsed.summary || '').trim(),
            flags: Array.isArray(parsed.flags) ? parsed.flags.filter(Boolean) : localScan.flags,
            factCheckNotes: Array.isArray(parsed.factCheckNotes) ? parsed.factCheckNotes.filter(Boolean) : [],
            improvedScenes:
                Array.isArray(parsed.improvedScenes) && parsed.improvedScenes.length === cleanScenes.length
                    ? parsed.improvedScenes.map((s) => String(s || '').trim() || '')
                    : cleanScenes
        };
    }

    function computeScriptWordBudget(format, durationTarget, sceneCount) {
        const defaultSec = format === 'long-video' ? 180 : format === 'story' ? 15 : 45;
        const parsedSec = parseInt(String(durationTarget || '').replace(/[^\d]/g, ''), 10);
        const targetSec = Number.isFinite(parsedSec) && parsedSec > 0 ? parsedSec : defaultSec;
        const minScenes = format === 'long-video' ? 8 : format === 'story' && targetSec <= 20 ? 3 : 3;
        const defaultAutoScenes = targetSec <= 20 ? 3 : targetSec <= 60 ? Math.max(4, Math.round(targetSec / 6)) : 12;
        const effScenes = Math.max(minScenes, Math.min(36, parseInt(sceneCount, 10) || defaultAutoScenes));
        const targetTotalWords = Math.max(24, Math.round(targetSec * 2.6));
        const wordsPerScene = Math.max(12, Math.min(48, Math.round(targetTotalWords / effScenes)));
        return { targetSec, effScenes, targetTotalWords, wordsPerScene };
    }

    function buildUnifiedProductionPrompt({
        topic = '',
        pillar = 'Đời sống',
        format = 'reels',
        tone = 'comedy-45s',
        aspectRatio = '9:16',
        durationTarget = '45s',
        sceneCount = 7,
        consistencyBible = ''
    } = {}) {
        const cleanTopic = String(topic || '').trim();
        const ratioInfo = describeAspectFraming(aspectRatio);
        const bible = App.brandKit?.getCharacterBible?.(consistencyBible) || '';
        const toneRule = TONE_GUIDES[tone] || TONE_GUIDES['comedy-45s'] || TONE_GUIDES.viral;
        const brandRule = App.brandKit?.buildScriptDirective?.(tone) || '';
        const antiRepeat = buildAntiRepeatClause();
        const isTextOnly = format === 'post-text';
        const isCarousel = format === 'carousel';
        const isImagePost = format === 'post-image' || format === 'post-image-text';
        const isLongVideo = format === 'long-video';
        const activeChannel = App.brandKit?.getActiveProfile?.()?.channelName || 'Creator Studio';
        const budget = computeScriptWordBudget(format, durationTarget, sceneCount);
        const durWordRule = `ĐÚNG ${budget.effScenes} cảnh thoại trong mảng "scenes", mỗi cảnh dài ${budget.wordsPerScene}–${budget.wordsPerScene + 5} từ tiếng Việt (TỔNG LỜI THOẠI ĐẠT ~${budget.targetTotalWords} từ để khớp ~${budget.targetSec} giây, mỗi cảnh ~5–6 giây vừa khít 1 clip Veo/Flow).`;

        const formatSpec = {
            reels: `REELS / SHORTS (${budget.targetSec}s, ${ratioInfo.key}): ${durWordRule} Cấu trúc kịch bản viral mạng xã hội: Cảnh 1 là Lời chào nhanh + Hook 3 giây đầu gây tò mò; các cảnh giữa triển khai tình huống đời thường, dẫn chứng & cao trào; cảnh cuối là Punchline + Câu hỏi kéo bình luận + CTA Follow kênh "${activeChannel}" + Lời tạm biệt.`,
            story: `STORY (${budget.targetSec}s, 9:16): ${durWordRule} Bắt đầu bằng lời chào/hook nhanh, triển khai 1 ý chính rõ ràng và kết bằng câu hỏi poll + kêu gọi Follow.`,
            'long-video': `VIDEO DÀI (${budget.targetSec}s, 16:9 ngang): ${durWordRule} Mở đầu có Intro chào khán giả & giữ chân 5 giây đầu; thân bài chia nhiều hồi phân tích sâu sắc có ví dụ thực tế; kết bài có Outro tổng kết + kêu gọi Like/Subscribe/Bình luận + lời tạm biệt. KÈM thumbnailHeadline & thumbnailPrompt chuẩn YouTube 16:9.`,
            carousel: `CAROUSEL BỘ ẢNH LƯỚT (${ratioInfo.key}): Tạo đúng ${Math.max(5, Math.min(8, sceneCount || 6))} slide trong mảng "slides" để đăng TikTok Photo Mode / Facebook / Instagram Carousel: Slide 1 là Cover Hook giật mắt; các Slide giữa mỗi slide 1 ý/bí quyết sắc bén (headline <=7 từ + body 1-2 câu súc tích); Slide cuối là Tóm tắt & CTA lưu/share.`,
            'post-image': `POST IMAGE (${ratioInfo.key}): Không cần thoại dài. Trả về scenes rỗng [], tạo "headline" (tối đa 7 chữ in hoa cực bắt mắt trên ảnh), "subheadline" (1 câu chú thích ngắn dưới ảnh <=14 chữ), "badgeText" (tag ngắn 2-3 chữ), và đúng 1 prompt ảnh TIẾNG VIỆT chi tiết trong "visualPrompts" sát chủ đề.`,
            'post-image-text': `POST IMAGE + TEXT (${ratioInfo.key}): Kết hợp ảnh Card viral ("headline" <=7 chữ, "subheadline" <=14 chữ, "badgeText", 1 prompt ảnh TIẾNG VIỆT trong "visualPrompts") VÀ 1 bài viết mạng xã hội đầy đủ ("postText" 3-4 đoạn 100-180 chữ có Hook + Câu chuyện đời thường + Câu hỏi kéo comment).`,
            'post-text': `POST TEXT (Status / Threads / X): Không tạo ảnh/video ("visualPrompts": [], "scenes": []). Tạo "headline" (câu mở đầu cực gắt) và "postText" (3-4 đoạn ngắn 60-140 chữ cực hợp văn phong tự nhiên, chạm tim đen & hỏi tương tác).`
        }[format] || `VIDEO (${budget.targetSec}s): ${durWordRule}`;

        const visualRule = isTextOnly
            ? 'mảng rỗng []'
            : isCarousel
                ? `đúng ${Math.max(5, Math.min(8, sceneCount || 6))} prompt ảnh TIẾNG VIỆT chi tiết trong "slides[].visualPrompt" (và lặp lại vào "visualPrompts") chuẩn ${ratioInfo.orientation}, không chữ trên ảnh`
                : isImagePost
                    ? `đúng 1 prompt ảnh TIẾNG VIỆT cực chất chuẩn ${ratioInfo.orientation}, không chữ trên ảnh`
                    : `ĐÚNG ${budget.effScenes} phần tử tương ứng 1-1 với từng cảnh trong "scenes", viết HOÀN TOÀN BẰNG TIẾNG VIỆT có dấu chuẩn Google Flow Veo 3.1 (${ratioInfo.orientation}, chân thực như ảnh/phim 1080p, nêu rõ bối cảnh Việt Nam, hành động khớp lời thoại, góc máy, KHÔNG lời thoại nói trong clip để khỏi đè giọng TTS, không chữ phụ đề trên màn hình)`;

        const prompt = `Bạn là Tổng Đạo Diễn kiêm Social Content Strategist cho kênh "${activeChannel}".
Chủ đề / Yêu cầu: "${cleanTopic}" (Chuyên mục: ${pillar})
ĐỊNH DẠNG MỤC TIÊU: ${formatSpec}
${toneRule}
${brandRule}
${CREATOR_ETHICS_AND_POLICY_RULE}
${antiRepeat}
${bible ? `CHARACTER & VISUAL BIBLE (lồng ghép nhất quán bằng tiếng Việt vào các visualPrompts): "${bible}"` : 'PHONG CÁCH HÌNH ẢNH TỰ DO: Tự thiết kế bối cảnh Việt Nam, con người hoặc đồ họa sát thực tế nhất với chủ đề bằng TIẾNG VIỆT.'}

NHIỆM VỤ TRONG 1 LẦN GỌI DUY NHẤT (trả JSON đầy đủ):
- "title": Tiêu đề hấp dẫn ngắn gọn tiếng Việt (tối đa 12 từ).
- "headline": Tiêu đề in to nổi bật trên ảnh/thumbnail (tối đa 7 từ).
- "subheadline": Dòng phụ ngắn gọn trên ảnh/banner (tối đa 14 từ).
- "badgeText": Nhãn ngắn 2-3 từ (VD: "${pillar}", "Mẹo Hay", "Góc Nhìn Mới").
- "hooks": Mảng đúng 3 phương án Hook 3 giây đầu KHÁC NHAU (1: Gây tò mò/Số liệu thật; 2: Hỏi xoáy/Đánh trúng nỗi đau; 3: Kể chuyện/Tình huống bất ngờ) để creator chọn A/B test.
- "scenes": ${isTextOnly || isImagePost || isCarousel ? 'Mảng rỗng [].' : `Mảng gồm ĐÚNG ${budget.effScenes} câu thoại tiếng Việt, MỖI câu thoại dài khoảng ${budget.wordsPerScene}–${budget.wordsPerScene + 6} từ (tổng cộng ~${budget.targetTotalWords} từ để khớp thời lượng ${budget.targetSec}s). Cảnh 1 có lời chào/mở màn, cảnh cuối có CTA Follow + lời tạm biệt; có thể thêm tag [Dẫn]:, [Mèo]:, [Nam]:, [Nữ]: nếu cần đối đáp.`}
- "visualPrompts": Mảng prompt TIẾNG VIỆT có dấu chuẩn Google Flow / Veo 3.1 (${visualRule}).
- "slides": ${isCarousel ? 'Mảng 5-7 object { headline, subheadline, body, visualPrompt } cho từng ảnh Carousel (visualPrompt viết bằng tiếng Việt).' : 'Mảng rỗng [] nếu không phải Carousel.'}
- "thumbnailHeadline": ${isLongVideo ? 'Tiêu đề 3-5 từ cực lớn cho Thumbnail YouTube 16:9.' : 'Chuỗi rỗng "" nếu không phải Video dài.'}
- "thumbnailPrompt": ${isLongVideo ? '1 prompt ảnh TIẾNG VIỆT 16:9 cho ảnh bìa YouTube độ tương phản cao, biểu cảm rõ, không chữ trên ảnh.' : 'Chuỗi rỗng "" nếu không phải Video dài.'}
- "postText": Bài đăng mạng xã hội đầy đủ 2-4 đoạn (đặc biệt chi tiết cho Post Text / Post Image + Text / Caption Video / Carousel).
- "hashtags": 5-7 hashtag tiếng Việt không dấu sát chủ đề.`;

        return { prompt, ratioInfo, isTextOnly, isImagePost, isCarousel, isLongVideo, budget };
    }

    function buildChatGptPromptText(opts = {}) {
        const { prompt } = buildUnifiedProductionPrompt(opts);
        return `${prompt}\n\nQUAN TRỌNG: CHỈ TRẢ VỀ DUY NHẤT 1 KHỐI CODE JSON HỢP LỆ (để copy dán thẳng lại vào ứng dụng).`;
    }

    async function generateUnifiedProductionPack({
        topic = '',
        pillar = 'Đời sống',
        format = 'reels',
        tone = 'comedy-45s',
        aspectRatio = '9:16',
        durationTarget = '45s',
        sceneCount = 5,
        consistencyBible = '',
        useGrounding = false,
        signal
    } = {}) {
        const cleanTopic = String(topic || '').trim();
        if (!cleanTopic) {
            throw new ApiError('EMPTY_KEYWORD', 'Hãy nhập chủ đề hoặc ý tưởng trước khi AI tạo trọn gói!');
        }
        if (!hasGeminiAuth() && !getOpenAiKey()) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key, Proxy URL hoặc OpenAI GPT Key. Hãy cài Key hoặc bấm "Prompt ChatGPT Free".');
        }

        const hasUrl = /https?:\/\/\S+/i.test(cleanTopic);
        const dedupSig = `unifiedPack:${format}:${tone}:${aspectRatio}:${durationTarget}:${sceneCount}:${useGrounding ? 'g' : 'ng'}:${hashString(cleanTopic + '|' + pillar)}`;
        return dedupedCall(dedupSig, async () => {
            checkCooldown('unifiedPack', API_POLICY.REWRITE_COOLDOWN_MS);
            const { prompt, isTextOnly, isImagePost, isCarousel, budget } = buildUnifiedProductionPrompt({
                topic: cleanTopic,
                pillar,
                format,
                tone,
                aspectRatio,
                durationTarget,
                sceneCount,
                consistencyBible
            });

            const tools = [];
            if (useGrounding) tools.push({ googleSearch: {} });
            if (hasUrl) tools.push({ urlContext: {} });

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                ...(tools.length > 0 ? { tools } : {}),
                generationConfig: {
                    temperature: useGrounding ? 0.72 : 0.96,
                    topP: 0.95,
                    maxOutputTokens: budget.targetSec >= 120 ? 8192 : 4096,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'OBJECT',
                        properties: {
                            title: { type: 'STRING' },
                            headline: { type: 'STRING' },
                            subheadline: { type: 'STRING' },
                            badgeText: { type: 'STRING' },
                            hooks: { type: 'ARRAY', items: { type: 'STRING' } },
                            scenes: { type: 'ARRAY', items: { type: 'STRING' } },
                            visualPrompts: { type: 'ARRAY', items: { type: 'STRING' } },
                            slides: {
                                type: 'ARRAY',
                                items: {
                                    type: 'OBJECT',
                                    properties: {
                                        headline: { type: 'STRING' },
                                        subheadline: { type: 'STRING' },
                                        body: { type: 'STRING' },
                                        visualPrompt: { type: 'STRING' }
                                    },
                                    required: ['headline', 'subheadline', 'body', 'visualPrompt']
                                }
                            },
                            thumbnailHeadline: { type: 'STRING' },
                            thumbnailPrompt: { type: 'STRING' },
                            postText: { type: 'STRING' },
                            hashtags: { type: 'STRING' }
                        },
                        required: ['title', 'headline', 'subheadline', 'badgeText', 'hooks', 'scenes', 'visualPrompts', 'postText', 'hashtags']
                    }
                }
            };

            const packTimeout = useGrounding || format === 'long-video' || format === 'carousel' ? 55000 : 45000;
            const res = await fetchTextWithFallback(payload, {
                signal,
                timeoutMs: packTimeout,
                tier: useGrounding ? 'quality' : 'fast',
                maxAttempts: 4
            });
            const raw = extractCandidateText(res);
            const parsed = safeExtractJsonFromText(raw);
            if (!parsed || !parsed.title) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về đúng gói sản xuất nội dung. Vui lòng thử lại.');
            }
            const cleanHooks = Array.isArray(parsed.hooks) ? parsed.hooks.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 4) : [];
            let cleanScenes = Array.isArray(parsed.scenes) ? parsed.scenes.map((s) => String(s || '').trim()).filter(Boolean) : [];
            const isVideoOutput = !isTextOnly && !isImagePost && !isCarousel;
            const countWords = (lines) =>
                (lines || []).reduce((acc, ln) => acc + String(ln || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim().split(/\s+/).filter(Boolean).length, 0);

            if (isVideoOutput && cleanScenes.length > 0 && countWords(cleanScenes) < budget.targetTotalWords * 0.72) {
                try {
                    const expandPrompt = `Kịch bản hiện tại chỉ có ${cleanScenes.length} cảnh (${countWords(cleanScenes)} từ), NGẮN HƠN mục tiêu ${budget.targetSec} giây (~${budget.targetTotalWords} từ).
Chủ đề: "${cleanTopic}" | Tiêu đề: "${String(parsed.title || cleanTopic)}".
Hãy VIẾT LẠI và MỞ RỘNG thành ĐÚNG ${budget.effScenes} cảnh thoại tiếng Việt chi tiết hơn (dẫn chứng cụ thể, tình huống đời thực, lời chào Intro ở cảnh 1 và CTA Follow + tạm biệt ở cảnh cuối), MỖI cảnh dài ${budget.wordsPerScene}–${budget.wordsPerScene + 6} từ (tổng đạt ~${budget.targetTotalWords} từ), kèm ĐÚNG ${budget.effScenes} visualPrompts tiếng Việt tương ứng 1-1.
Trả JSON: { "scenes": [...], "visualPrompts": [...] }`;
                    const expRes = await fetchTextWithFallback(
                        {
                            contents: [{ parts: [{ text: expandPrompt }] }],
                            generationConfig: {
                                temperature: 0.85,
                                maxOutputTokens: budget.targetSec >= 120 ? 8192 : 4096,
                                responseMimeType: 'application/json',
                                responseSchema: {
                                    type: 'OBJECT',
                                    properties: {
                                        scenes: { type: 'ARRAY', items: { type: 'STRING' } },
                                        visualPrompts: { type: 'ARRAY', items: { type: 'STRING' } }
                                    },
                                    required: ['scenes', 'visualPrompts']
                                }
                            }
                        },
                        { signal, timeoutMs: 45000, tier: 'fast', maxAttempts: 3 }
                    );
                    const expParsed = safeExtractJsonFromText(extractCandidateText(expRes));
                    const expanded = Array.isArray(expParsed?.scenes) ? expParsed.scenes.map((s) => String(s || '').trim()).filter(Boolean) : [];
                    if (expanded.length >= Math.max(cleanScenes.length, 3) && countWords(expanded) > countWords(cleanScenes)) {
                        cleanScenes = expanded;
                        if (Array.isArray(expParsed?.visualPrompts) && expParsed.visualPrompts.length > 0) {
                            parsed.visualPrompts = expParsed.visualPrompts;
                        }
                    }
                } catch (expErr) {
                    console.debug('Auto duration expansion skipped:', expErr?.message || expErr);
                }
            }
            const cleanSlides = Array.isArray(parsed.slides)
                ? parsed.slides
                      .filter((sl) => sl && (sl.headline || sl.body))
                      .map((sl) => ({
                          headline: String(sl.headline || '').trim(),
                          subheadline: String(sl.subheadline || '').trim(),
                          body: String(sl.body || '').trim(),
                          visualPrompt: String(sl.visualPrompt || '').trim()
                      }))
                : [];
            const cleanPrompts = Array.isArray(parsed.visualPrompts) && parsed.visualPrompts.length > 0
                ? parsed.visualPrompts.map((p) => String(p || '').trim()).filter(Boolean)
                : cleanSlides.map((sl) => sl.visualPrompt).filter(Boolean);
            const groundingChunks = res?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
            const sources = groundingChunks
                .map((c) => (c?.web?.uri ? { title: c.web.title || c.web.uri, url: c.web.uri } : null))
                .filter(Boolean)
                .slice(0, 4);

            recordCreativeItems([parsed.title, parsed.headline]);
            return {
                title: String(parsed.title || '').trim(),
                headline: String(parsed.headline || '').trim(),
                subheadline: String(parsed.subheadline || '').trim(),
                badgeText: String(parsed.badgeText || '').trim(),
                hooks: cleanHooks,
                scenes: cleanScenes,
                slides: cleanSlides,
                visualPrompts: cleanPrompts,
                thumbnailHeadline: String(parsed.thumbnailHeadline || '').trim(),
                thumbnailPrompt: String(parsed.thumbnailPrompt || '').trim(),
                postText: String(parsed.postText || '').trim(),
                hashtags: String(parsed.hashtags || '').trim(),
                sources
            };
        });
    }

    function clearMediaCaches() {
        caches.prompts.clear();
        caches.ttsPcm.clear();
        caches.images.clear();
        exhaustedModels.clear();
        rateLimitedUntil.clear();
        App.idbCache?.clearAll?.().catch(() => {});
        try {
            global.localStorage?.removeItem(RECENT_HISTORY_KEY);
            global.sessionStorage?.removeItem(RECENT_HISTORY_KEY);
        } catch (clearErr) {
            console.debug('Could not clear recent topic history:', clearErr?.message || clearErr);
        }
    }

    App.geminiApi = {
        ApiError,
        hasGeminiAuth,
        isRemoteHttpOrigin,
        testApiKey,
        testOpenAiKey,
        buildChatGptPromptText,
        discoverAvailableTextModels,
        generateUnifiedProductionPack,
        generateConnectedSeries,
        generateNextSeriesEpisode,
        generateRealisticVisualPrompts,
        generateCartoonVisualPrompts,
        generateGoogleFlowPrompts,
        fetchDailyTrendsAndNews,
        quickLocalPolicyScan,
        auditScriptPolicyAndFacts,
        generateLayeredAiScenes,
        generateMultiBeatStoryboard,
        generateMultiPlatformCaptions,
        fetchSceneTtsPcm,
        fetchCombinedTtsPcm,
        fetchCombinedTtsChunks,
        fetchMultiSpeakerTtsPcm,
        fetchBatchLiveTtsPcm,
        fetchExtendedVoices,
        fetchSceneImageDataUrl,
        generateOmniVideoClip,
        generateLyriaMusic,
        clearMediaCaches
    };
})(window);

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
    const { GEMINI_BASE_URL, GEMINI_LIVE_WS_URL, MODELS, API_POLICY } = App.CONFIG;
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

    const RECENT_HISTORY_KEY = 'reels_ai_creative_history_v1';
    let creativeCounter = 0;

    function loadRecentCreativeItems() {
        try {
            const raw = global.sessionStorage?.getItem(RECENT_HISTORY_KEY);
            const arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr.filter(Boolean).slice(0, 24) : [];
        } catch (_) {
            return [];
        }
    }

    function recordCreativeItems(items = []) {
        try {
            const current = loadRecentCreativeItems();
            const incoming = (Array.isArray(items) ? items : [items])
                .map((x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 90))
                .filter(Boolean);
            const merged = [...new Set([...incoming, ...current])].slice(0, 24);
            global.sessionStorage?.setItem(RECENT_HISTORY_KEY, JSON.stringify(merged));
        } catch (_) {}
    }

    function createCreativeToken() {
        creativeCounter = (creativeCounter + 1) % 100000;
        const rnd = Math.floor(Math.random() * 0xffffff).toString(36);
        return `${Date.now().toString(36)}-${creativeCounter}-${rnd}`;
    }

    function buildAntiRepeatClause(extraAvoid = []) {
        const recent = [...new Set([...(Array.isArray(extraAvoid) ? extraAvoid : []), ...loadRecentCreativeItems()])]
            .map((x) => String(x || '').trim())
            .filter(Boolean)
            .slice(0, 20);
        if (recent.length === 0) return '';
        return `\nQUY TẮC CHỐNG TRÙNG LẶP TUYỆT ĐỐI: Không lặp lại tiêu đề, mô-típ, góc khai thác, nhân vật hoặc câu mở đầu giống các ý đã tạo trước đó: [${recent.join(' | ')}]. Phải nghĩ ra góc tiếp cận, tình huống và cách dẫn dắt HOÀN TOÀN MỚI.`;
    }

    const inFlight = new Map();
    const cooldowns = new Map();
    let lastActiveTextModel = '';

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

    async function fetchGeminiWithRetry(model, payload, { signal, apiKeyOverride, timeoutMs } = {}) {
        const apiKey = apiKeyOverride !== undefined ? String(apiKeyOverride).trim() : getApiKey();
        if (!apiKey) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key Free. Hãy bấm "Cài API Key" để dán key miễn phí.');
        }
        const url = `${GEMINI_BASE_URL}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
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
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(payload)
                        },
                        effectiveTimeout,
                        signal
                    );
                } catch (networkErr) {
                    if (networkErr.name === 'AbortError') throw networkErr;
                    if (networkErr.code === 'TIMEOUT') {
                        if (attempt === API_POLICY.MAX_RETRIES) throw networkErr;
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
                    return await readJsonWithTimeout(response, Math.min(20000, effectiveTimeout));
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
                        ? 'API Key chưa được cấu hình hoặc không hợp lệ.'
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

    function scoreDiscoveredTextModel(id) {
        const lower = id.toLowerCase();
        if (lower === 'gemini-4-hydrogen') return 100;
        if (lower === 'gemini-2.5-flash-lite') return 98;
        if (lower === 'gemini-3.5-flash-lite') return 96;
        if (lower === 'gemini-2.5-flash') return 94;
        if (lower === 'gemini-3.1-flash-lite') return 92;
        if (lower === 'gemini-4-neon') return 90;
        if (lower === 'gemini-2.0-flash-lite') return 89;
        if (lower === 'gemini-4-argon') return 88;
        if (lower === 'gemini-2.0-flash') return 86;
        if (lower.includes('flash-lite')) return 84;
        if (lower.includes('flash')) return 80;
        if (lower.includes('hydrogen')) return 78;
        if (lower.startsWith('gemma-4-31b')) return 74;
        if (lower.startsWith('gemma-4')) return 70;
        if (lower.startsWith('gemma-3-27b')) return 68;
        if (lower.includes('gemma')) return 62;
        if (lower.includes('pro')) return 55;
        return 40;
    }

    async function discoverAvailableTextModels(apiKey, { signal, forceRefresh = false } = {}) {
        const cleanKey = String(apiKey || '').trim();
        if (!cleanKey) return [];
        const keyHash = hashString(cleanKey);
        if (!forceRefresh && caches.modelsByKey.has(keyHash)) {
            return caches.modelsByKey.get(keyHash);
        }
        try {
            const url = `${GEMINI_BASE_URL}?key=${encodeURIComponent(cleanKey)}&pageSize=100`;
            const res = await fetchWithTimeout(url, { method: 'GET' }, 8500, signal);
            if (!res.ok) return [];
            const data = await readJsonWithTimeout(res, 8500);
            const list = Array.isArray(data?.models) ? data.models : [];
            const excludedRx = /embedding|imagen|nano-banana|image|tts|live|omni|genie|lyria|transcribe|robotics|computer-use|deep-research|decision|aqa|thinking|audio/i;
            const filtered = list
                .filter((m) => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
                .map((m) => String(m.name || '').replace(/^models\//, '').trim())
                .filter((id) => id && !excludedRx.test(id))
                .sort((a, b) => scoreDiscoveredTextModel(b) - scoreDiscoveredTextModel(a));
            caches.modelsByKey.set(keyHash, filtered);
            return filtered;
        } catch (err) {
            if (err.name === 'AbortError') throw err;
            return [];
        }
    }

    function adaptPayloadForModel(modelName, payload) {
        const isGemma = /^gemma-/i.test(String(modelName || ''));
        if (!isGemma || !payload?.generationConfig) return payload;
        const nextConfig = { ...payload.generationConfig };
        const wantsJson = Boolean(nextConfig.responseSchema || nextConfig.responseMimeType === 'application/json');
        delete nextConfig.responseSchema;
        delete nextConfig.responseMimeType;
        if (!wantsJson || !Array.isArray(payload.contents) || payload.contents.length === 0) {
            return { ...payload, generationConfig: nextConfig };
        }
        const nextContents = payload.contents.map((c, idx) => {
            if (idx !== 0 || !Array.isArray(c.parts) || c.parts.length === 0) return c;
            const firstText = String(c.parts[0]?.text || '');
            if (/chỉ trả về.*json/i.test(firstText)) return c;
            const jsonGuard = '\n\nQUAN TRỌNG: CHỈ TRẢ VỀ DUY NHẤT 1 KHỐI JSON HỢP LỆ (KHÔNG giải thích thêm ngoài JSON).';
            const nextParts = c.parts.map((p, pIdx) => (pIdx === 0 && typeof p.text === 'string' ? { ...p, text: p.text + jsonGuard } : p));
            return { ...c, parts: nextParts };
        });
        return { ...payload, contents: nextContents, generationConfig: nextConfig };
    }

    async function fetchTextWithFallback(payload, { signal, apiKeyOverride, timeoutMs, maxAttempts = 3 } = {}) {
        const activeKey = apiKeyOverride !== undefined ? String(apiKeyOverride).trim() : getApiKey();
        if (!activeKey) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key Free. Hãy bấm "Cài API Key" để dán key miễn phí.');
        }
        const preferred = App.store?.getState?.().textModel || 'auto';
        const cachedDiscovered = caches.modelsByKey.get(hashString(activeKey)) || [];
        const staticCandidates = [MODELS.TEXT, ...(MODELS.TEXT_FALLBACKS || [])];

        // When available models are already discovered for this key, prioritize them directly instead of wasting time on missing names
        const initialList = cachedDiscovered.length > 0
            ? [
                  preferred && preferred !== 'auto' ? preferred : null,
                  lastActiveTextModel && cachedDiscovered.includes(lastActiveTextModel) ? lastActiveTextModel : null,
                  ...cachedDiscovered.slice(0, 8)
              ]
            : [
                  preferred && preferred !== 'auto' ? preferred : null,
                  lastActiveTextModel || null,
                  ...staticCandidates
              ];

        const tried = new Set();
        const queue = [];
        initialList.filter(Boolean).forEach((m) => {
            if (!queue.includes(m)) queue.push(m);
        });

        let lastErr = null;
        let didDiscoverLive = cachedDiscovered.length > 0;
        const perCallTimeout = Number(timeoutMs) || API_POLICY.REQUEST_TIMEOUT_MS || 22000;
        const maxWallMs = Math.max(perCallTimeout * 2.2, 48000);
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
                    timeoutMs: perCallTimeout
                });
                lastActiveTextModel = modelName;
                return res;
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                lastErr = err;
                const shouldFallback =
                    err.status === 404 ||
                    err.status === 400 ||
                    err.status === 429 ||
                    err.status === 500 ||
                    err.status === 502 ||
                    err.status === 503 ||
                    err.status === 504 ||
                    err.code === 'BAD_REQUEST' ||
                    err.code === 'TIMEOUT' ||
                    err.code === 'QUOTA_EXHAUSTED' ||
                    err.code === 'RATE_LIMITED' ||
                    err.code === 'NETWORK_ERROR' ||
                    err.code === 'SERVER_ERROR';

                if (!didDiscoverLive && shouldFallback) {
                    didDiscoverLive = true;
                    const discovered = await discoverAvailableTextModels(activeKey, { signal });
                    if (discovered.length > 0) {
                        // Prune remaining untested static names that do not exist on this key
                        queue.length = idx + 1;
                        discovered.slice(0, 8).forEach((dm) => {
                            if (!tried.has(dm) && !queue.includes(dm)) queue.push(dm);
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
        if (!clean) throw new ApiError('MISSING_API_KEY', 'Vui lòng nhập API Key');

        const discoveredModels = await discoverAvailableTextModels(clean, { forceRefresh: true });
        const payload = {
            contents: [{ parts: [{ text: 'Reply with OK' }] }],
            generationConfig: { maxOutputTokens: 8 }
        };
        await fetchTextWithFallback(payload, { apiKeyOverride: clean });
        return {
            ok: true,
            activeModel: lastActiveTextModel || MODELS.TEXT,
            discoveredModels
        };
    }

    const TONE_GUIDES = {
        viral: 'Phong cách TRIỆU VIEW BẮT TREND: Hook cực gắt dưới 15 từ đánh thẳng vào sai lầm/bí mật/tình huống thực tế; văn nói đời thường gãy gọn ("Khoan đã...", "Nghe vô lý nhưng..."); có bước ngoặt bất ngờ ở cảnh cuối; CTA đặt câu hỏi kích thích bình luận.',
        funny: 'Phong cách HÀI XÉO XẮT / GEN Z: Tự trào, lầy lội, duyên dáng nhưng văn minh; câu ngắn tung hứng với bạn thân; CTA rủ bạn bè vào điểm danh.',
        drama: 'Phong cách CẢNH BÁO / KỊCH TÍNH: Mở đầu khẩn cấp gây chú ý ("Dừng lại 3 giây nếu bạn đang..."); chỉ rõ rủi ro mất tiền/sức khỏe có căn cứ thực tế; giải pháp an toàn; CTA nhắc người thân lưu ý.',
        healing: 'Phong cách TÂM SỰ / CHỮA LÀNH: Thủ thỉ gần gũi, chạm đúng nỗi lòng người đi làm/người trẻ; hình ảnh đời thường ấm áp; CTA tạo cảm giác được lắng nghe.'
    };

    const CREATOR_ETHICS_AND_POLICY_RULE = `NGUYÊN TẮC CREATOR CHUYÊN NGHIỆP (BẮT BUỘC TUÂN THỦ):
- CHỐNG TIN GIẢ & SAI SỰ THẬT: Tuyệt đối KHÔNG tự bịa số liệu thống kê, tỷ lệ phần trăm giả ("98,7% chuyên gia...", "Đại học X vừa công bố...") hay trích dẫn nghiên cứu không có thật; nếu chia sẻ mẹo/kinh nghiệm, diễn đạt trung thực ("nhiều người thường gặp", "một thói quen hữu ích", "theo kinh nghiệm thực tế").
- TUÂN THỦ CHÍNH SÁCH FACEBOOK REELS / TIKTOK / YOUTUBE SHORTS: Tuyệt đối KHÔNG cam kết chữa bệnh 100%, KHÔNG hứa làm giàu phi thực tế ("lãi 100%, không rủi ro"), KHÔNG kích động thù ghét/bạo lực, KHÔNG dụ tương tác spam ("tag 5 người nhận quà", "không follow sẽ xui").`;

    async function dumpFreshScripts({ existingTitles, category, categoryLabel, customTopic = '', tone = 'viral', durationTarget = '30s', count = 5, signal }) {
        if (!getApiKey()) {
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key Free. Hãy bấm "Cài API Key" để dán key miễn phí.');
        }
        const durKey = String(durationTarget || '30s');
        const creativeSeed = createCreativeToken();
        return dedupedCall(`dumpScripts:${category}:${tone}:${durKey}:${creativeSeed}`, async () => {
            checkCooldown('dumpScripts', API_POLICY.DUMP_COOLDOWN_MS);

            const isLong = durKey === '1m' || durKey === '2m' || durKey === '3m';
            const targetCount = isLong ? (durKey === '1m' ? 4 : 3) : Math.max(3, Math.min(6, parseInt(count, 10) || 5));
            const bodyIdeaGuide = durKey === '3m'
                ? 'Đúng 22–28 ý chi tiết (mỗi ý 14–22 từ, dùng ký tự "• " đầu dòng), triển khai sâu bối cảnh, ví dụ thực tế, phân tích đa chiều & cao trào (~3 phút đọc)'
                : durKey === '2m'
                    ? 'Đúng 15–20 ý chi tiết (mỗi ý 14–20 từ, dùng ký tự "• " đầu dòng), triển khai có dẫn chứng, ví dụ & bước ngoặt (~2 phút đọc)'
                    : durKey === '1m'
                        ? 'Đúng 10–13 ý mạch lạc (mỗi ý 12–18 từ, dùng ký tự "• " đầu dòng), có cao trào và bước ngoặt rõ ràng (~1 phút đọc)'
                        : 'Đúng 5–6 ý ngắn (mỗi ý 12–20 từ, dùng ký tự "• " đầu dòng), nhịp cuốn, có cao trào hoặc bước ngoặt bất ngờ ở cuối';
            const durExample = durKey === '3m' ? '"2m50s", "3m10s"' : durKey === '2m' ? '"1m55s", "2m15s"' : durKey === '1m' ? '"58s", "1m10s"' : '"28s", "32s"';

            const toneRule = TONE_GUIDES[tone] || TONE_GUIDES.viral;
            const cleanCustom = String(customTopic || '').trim();
            const antiRepeat = buildAntiRepeatClause(existingTitles);

            const categoryContext = cleanCustom
                ? `CHỦ ĐỀ TRỌNG TÂM DO NGƯỜI DÙNG YÊU CẦU: "${cleanCustom}". Hãy tự sáng tạo ${targetCount} góc nhìn hoàn toàn mới mẻ, chưa từng lặp lại xoay quanh chủ đề này (mã sáng tạo ${creativeSeed}).`
                : category !== 'all'
                    ? `Tự do sáng tạo ${targetCount} câu chuyện/góc tiếp cận hoàn toàn mới lạ thuộc ngách "${categoryLabel || category}" (mã sáng tạo ${creativeSeed}).`
                    : `Hãy tự do sáng tạo ${targetCount} chủ đề HOÀN TOÀN NGẪU NHIÊN, ĐỘC ĐÁO, ĐA DẠNG LĨNH VỰC (mỗi kịch bản một ngành nghề/tình huống đời sống/tâm lý/khoa học/mẹo thực tế bất ngờ khác nhau — mã sáng tạo ${creativeSeed}).`;

            const prompt = `Bạn là Creative Director chuyên viết kịch bản Facebook Reels / TikTok / YouTube Shorts triệu view tại Việt Nam với nguồn ý tưởng vô tận.
Hãy sáng tạo ĐÚNG ${targetCount} kịch bản HOÀN TOÀN MỚI LẠ, ĐỘT PHÁ, ĐỜI THỰC, ĐỌC LÊN NGHE NHƯ NGƯỜI THẬT KỂ CHUYỆN (tuyệt đối CẤM văn phong sách giáo khoa, sáo rỗng hay lặp lại ý cũ).
${toneRule}
${CREATOR_ETHICS_AND_POLICY_RULE}
${categoryContext}
${antiRepeat}
QUY TẮC BẮT BUỘC:
- Hook (3 giây đầu): Tối đa 16 từ, đánh thẳng vào tình huống đời thật, drama nghề nghiệp, sai lầm mất tiền hoặc POV ai cũng từng dính.
- Body: ${bodyIdeaGuide}.
- CTA: Đặt câu hỏi mở kích thích đồng nghiệp/người cùng ngành/người xem vào bình luận hoặc tag nhau.
- category: Chọn đúng 1 trong 10 giá trị: "office", "career", "finance", "humor", "lifehack", "warning", "reminder", "music", "vlog", "bts".
- duration: Ví dụ ${durExample}.
- viralScore: Từ "94%" đến "99%".
- hashtags: 4-5 hashtag tiếng Việt không dấu.
- Trả về đúng JSON Array gồm ${targetCount} object với các trường: title, category, duration, viralScore, hook, body, cta, hashtags.`;

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 1.08,
                    topP: 0.95,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'ARRAY',
                        items: {
                            type: 'OBJECT',
                            properties: {
                                title: { type: 'STRING' },
                                category: { type: 'STRING' },
                                duration: { type: 'STRING' },
                                viralScore: { type: 'STRING' },
                                hook: { type: 'STRING' },
                                body: { type: 'STRING' },
                                cta: { type: 'STRING' },
                                hashtags: { type: 'STRING' }
                            },
                            required: ['title', 'category', 'duration', 'viralScore', 'hook', 'body', 'cta', 'hashtags']
                        }
                    }
                }
            };

            const result = await fetchTextWithFallback(payload, { signal, timeoutMs: isLong ? 55000 : 28000 });
            const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (!rawText) throw new ApiError('EMPTY_RESPONSE', 'Không nhận được phản hồi kịch bản từ AI');
            const parsed = safeExtractJsonFromText(rawText);
            if (!Array.isArray(parsed)) throw new ApiError('INVALID_JSON', 'Dữ liệu AI trả về không đúng định dạng mảng kịch bản');
            recordCreativeItems(parsed.flatMap((x) => [x?.title, x?.hook]));
            return parsed;
        });
    }

    async function enhanceStorytelling({ title, draftLines, tone = 'viral', targetCount = 5, onProgress = null, signal }) {
        checkCooldown('rewriteStory', API_POLICY.REWRITE_COOLDOWN_MS);

        const count = Math.max(5, Math.min(65, parseInt(targetCount, 10) || 5));
        const toneRule = TONE_GUIDES[tone] || TONE_GUIDES.viral;
        const CHUNK_SIZE = 15;
        const wordPace = count >= 14 ? '14–22 từ (~4 giây/cảnh để người xem nghe sâu và cuốn hút)' : '12–20 từ (~2.5–3 giây/cảnh)';
        const creativeSeed = createCreativeToken();
        const antiRepeat = buildAntiRepeatClause([title, ...(draftLines || []).slice(0, 2)]);

        return dedupedCall(`rewrite:${tone}:${count}:${creativeSeed}`, async () => {
            if (count <= 16) {
                const prompt = `Bạn là biên kịch triệu view chuyên viết lời bình (voice-over) nhiều phân cảnh cho Facebook Reels / TikTok tại Việt Nam (mã sáng tạo ${creativeSeed}).
Hãy viết lại & nâng tầm kịch bản sau thành ĐÚNG ${count} đoạn lời thoại HOÀN TOÀN MỚI MẺ, bất ngờ, VĂN NÓI ĐỜI THƯỜNG thật cuốn, có cao trào và góc kể chuyện độc đáo khác hẳn bản nháp cũ (TUYỆT ĐỐI CẤM văn sách giáo khoa hay viết na ná bản gốc).
${toneRule}
${CREATOR_ETHICS_AND_POLICY_RULE}
${antiRepeat}

Tiêu đề: "${title}"
Ý tưởng gốc:
${draftLines.join('\n')}

Yêu cầu nghiêm ngặt cho ĐÚNG ${count} cảnh (mỗi cảnh ${wordPace}):
- Cảnh 1 (Hook 3 giây đầu): Mở đầu gây tò mò cực mạnh theo một góc tiếp cận mới hoàn toàn khiến người lướt phải khựng lại.
- Các cảnh giữa (Cảnh 2 đến Cảnh ${count - 1}): Chia nhỏ diễn biến thành từng bước / từng tình huống chi tiết tăng dần cảm xúc, có cú ngoặt bất ngờ ở đoạn 2/3 cuối.
- Cảnh ${count} (Chốt & CTA): Kết luận đắt giá hoặc đặt câu hỏi mở kích thích comment / theo dõi tiếp.`;

                const payload = {
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                        temperature: 1.05,
                        topP: 0.95,
                        responseMimeType: 'application/json',
                        responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
                    }
                };
                const result = await fetchTextWithFallback(payload, { signal, timeoutMs: count >= 12 ? 45000 : 26000 });
                const raw = result?.candidates?.[0]?.content?.parts?.[0]?.text;
                const parsed = safeExtractJsonFromText(raw);
                if (!Array.isArray(parsed) || parsed.length < Math.min(count, 4)) {
                    throw new ApiError('INVALID_JSON', `AI chưa trả về đủ ${count} phân cảnh lời thoại`);
                }
                const out = parsed.slice(0, count).map((s) => String(s || '').trim()).filter(Boolean);
                recordCreativeItems(out.slice(0, 2));
                return out;
            }

            // Long-form multi-part storytelling (>16 scenes / 1-5 phút)
            const totalParts = Math.ceil(count / CHUNK_SIZE);
            const allScenes = [];
            for (let partIdx = 0; partIdx < totalParts; partIdx++) {
                const remain = count - allScenes.length;
                const partNeed = Math.min(CHUNK_SIZE, remain);
                const isFirst = partIdx === 0;
                const isLast = partIdx === totalParts - 1;
                const tailCtx = allScenes.slice(-3).map((s, idx) => `${allScenes.length - Math.min(3, allScenes.length) + idx + 1}. "${s}"`).join('\n');
                if (onProgress) onProgress(partIdx + 1, totalParts, allScenes.length, count);

                const partPrompt = `Bạn là biên kịch video dài (1–5 phút) chuyên viết lời bình kể chuyện cuốn hút cho Facebook Reels / YouTube Shorts / TikTok (mã sáng tạo ${creativeSeed}).
Tiêu đề: "${title}"
Ý tưởng gốc:
${draftLines.join('\n')}
${toneRule}
${CREATOR_ETHICS_AND_POLICY_RULE}

ĐÂY LÀ PHẦN ${partIdx + 1}/${totalParts} của kịch bản tổng ${count} cảnh (mỗi cảnh ${wordPace}).
${isFirst
    ? `- Cảnh 1 phải là Hook 3 giây cực cuốn theo góc kể hoàn toàn mới; các cảnh còn lại mở đầu câu chuyện, đặt vấn đề và triển khai lớp lang đầu tiên. KHÔNG viết câu chào kết CTA ở phần này.`
    : `- Các cảnh ngay trước đó vừa nói:\n${tailCtx}\n- HÃY VIẾT TIẾP LIỀN MẠCH từ ý cuối trên, đào sâu ví dụ thực tế / phân tích chi tiết / cú twist mới, TUYỆT ĐỐI KHÔNG lặp lại nội dung đã nói.${isLast ? ' Cảnh cuối cùng chốt thông điệp đắt giá & CTA bình luận/theo dõi.' : ' KHÔNG viết CTA kết video vì còn phần tiếp theo.'}`}
Trả về đúng JSON Array gồm ${partNeed} chuỗi lời thoại tiếng Việt tự nhiên.`;

                const payload = {
                    contents: [{ parts: [{ text: partPrompt }] }],
                    generationConfig: {
                        temperature: 1.02,
                        topP: 0.95,
                        responseMimeType: 'application/json',
                        responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
                    }
                };
                const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 50000 });
                const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
                const parsed = safeExtractJsonFromText(raw);
                if (!Array.isArray(parsed) || parsed.length < 2) {
                    if (allScenes.length >= 6) break;
                    throw new ApiError('INVALID_JSON', `AI chưa trả về đủ Phần ${partIdx + 1}/${totalParts}`);
                }
                parsed.slice(0, partNeed).forEach((s) => {
                    const clean = String(s || '').trim();
                    if (clean) allScenes.push(clean);
                });
            }
            recordCreativeItems(allScenes.slice(0, 2));
            return allScenes.slice(0, count);
        });
    }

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

        return dedupedCall(`series:${tone}:${epCount}:${scCount}:${creativeSeed}`, async () => {
            const result = await fetchTextWithFallback(payload, { signal, timeoutMs: scCount >= 14 ? 60000 : 35000 });
            const raw = result?.candidates?.[0]?.content?.parts?.[0]?.text;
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

        return dedupedCall(`next-ep:${nextEpNum}:${creativeSeed}`, async () => {
            const result = await fetchTextWithFallback(payload, { signal });
            const raw = result?.candidates?.[0]?.content?.parts?.[0]?.text;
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

    async function dumpTopicToStudioContent({ keyword, tone = 'viral', targetCount = 8, onProgress = null, signal } = {}) {
        const cleanKw = String(keyword || '').trim();
        if (!cleanKw) {
            throw new ApiError('EMPTY_KEYWORD', 'Vui lòng nhập từ khóa chủ đề trước khi AI dump nội dung.');
        }
        const count = Math.max(5, Math.min(65, parseInt(targetCount, 10) || 8));
        const toneRule = TONE_GUIDES[tone] || TONE_GUIDES.viral;
        const creativeSeed = createCreativeToken();
        const antiRepeat = buildAntiRepeatClause();

        const CHUNK_SIZE = 15;
        const wordPace = count >= 14 ? '14–22 từ (~4 giây/cảnh để đủ chiều sâu thời lượng dài)' : '10–20 từ (~2–3 giây/cảnh)';

        return dedupedCall(`kw-studio:${tone}:${count}:${creativeSeed}`, async () => {
            if (!getApiKey()) {
                throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key Free. Hãy bấm "Cài API Key" để dán key miễn phí.');
            }
            checkCooldown('dumpKeywordStudio', API_POLICY.REWRITE_COOLDOWN_MS);

            if (count <= 16) {
                const prompt = `Bạn là Đạo Diễn & Biên Kịch Video (Facebook Reels / TikTok / YouTube Shorts) hàng đầu Việt Nam (mã sáng tạo ${creativeSeed}).
Từ khóa / Chủ đề người dùng nhập: "${cleanKw}"
${toneRule}
${CREATOR_ETHICS_AND_POLICY_RULE}
${antiRepeat}

NHIỆM VỤ:
Dựa hoàn toàn vào từ khóa "${cleanKw}", tự sáng tạo ngay 1 kịch bản video HOÀN TOÀN MỚI LẠ theo một góc tiếp cận độc đáo chưa từng trùng lặp, văn nói tự nhiên đời thường, cuốn hút từ giây đầu tiên và khớp nhịp hoạt hình 2D:
1. "title": Tiêu đề cực hút (tối đa 12 từ).
2. "scenes": Mảng ĐÚNG ${count} câu lời thoại nối tiếp nhau theo diễn biến (mỗi câu ${wordPace}, có Hook cảnh 1 -> Thân bài/ví dụ thực tế/so sánh chi tiết -> Chốt & CTA đặt câu hỏi ở cảnh cuối).
3. "caption": Caption 2–3 đoạn ngắn sẵn sàng copy đăng video.
4. "hashtags": 5–7 hashtag tiếng Việt không dấu sát từ khóa "${cleanKw}".`;

                const payload = {
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                        temperature: 1.05,
                        topP: 0.95,
                        responseMimeType: 'application/json',
                        responseSchema: {
                            type: 'OBJECT',
                            properties: {
                                title: { type: 'STRING' },
                                scenes: { type: 'ARRAY', items: { type: 'STRING' } },
                                caption: { type: 'STRING' },
                                hashtags: { type: 'STRING' }
                            },
                            required: ['title', 'scenes', 'caption', 'hashtags']
                        }
                    }
                };

                const res = await fetchTextWithFallback(payload, { signal, timeoutMs: count >= 12 ? 45000 : 26000 });
                const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
                const parsed = safeExtractJsonFromText(raw);
                if (!parsed || !Array.isArray(parsed.scenes) || parsed.scenes.length < 3) {
                    throw new ApiError('INVALID_JSON', 'AI chưa trả về đủ các phân cảnh nội dung cho từ khóa này.');
                }
                const scenes = parsed.scenes.slice(0, count).map((s) => String(s || '').trim()).filter(Boolean);
                const caption = String(parsed.caption || '').trim();
                const hashtags = String(parsed.hashtags || '').trim();
                const out = {
                    title: String(parsed.title || cleanKw).trim(),
                    scenes,
                    caption,
                    hashtags,
                    fullPost: [caption, hashtags].filter(Boolean).join('\n\n').trim()
                };
                recordCreativeItems([out.title, scenes[0]]);
                return out;
            }

            // Long-form script (>16 scenes, 1-5 phút): split into cohesive story chapters
            const totalParts = Math.ceil(count / CHUNK_SIZE);
            let resolvedTitle = cleanKw;
            let resolvedCaption = '';
            let resolvedHashtags = '';
            const allScenes = [];

            for (let partIdx = 0; partIdx < totalParts; partIdx++) {
                const remain = count - allScenes.length;
                const partNeed = Math.min(CHUNK_SIZE, remain);
                const isFirst = partIdx === 0;
                const isLast = partIdx === totalParts - 1;
                if (onProgress) onProgress(partIdx + 1, totalParts, allScenes.length, count);

                const tailCtx = allScenes.slice(-3).map((s, idx) => `${allScenes.length - Math.min(3, allScenes.length) + idx + 1}. "${s}"`).join('\n');
                const partPrompt = isFirst
                    ? `Bạn là Đạo Diễn & Biên Kịch Video Kể Chuyện Thời Lượng Dài (1–5 phút) hàng đầu Việt Nam (mã sáng tạo ${creativeSeed}).
Từ khóa / Chủ đề: "${cleanKw}"
${toneRule}
${CREATOR_ETHICS_AND_POLICY_RULE}
${antiRepeat}

ĐÂY LÀ PHẦN 1/${totalParts} của video tổng ${count} phân cảnh (~${Math.round((count * 4.2) / 60 * 10) / 10} phút):
- Hãy viết "title", "caption", "hashtags", và "scenes" gồm ĐÚNG ${partNeed} câu lời thoại mở đầu theo một góc khai thác thật mới lạ (mỗi câu ${wordPace}).
- Cảnh 1 là Hook 3s cực cuốn; các cảnh tiếp theo đặt vấn đề, dẫn chứng và mở đầu mạch truyện lôi cuốn. CHƯA viết câu chốt CTA ở phần này.`
                    : `Bạn đang viết tiếp PHẦN ${partIdx + 1}/${totalParts} cho video dài "${resolvedTitle}" (Chủ đề: "${cleanKw}", tổng ${count} cảnh, mã ${creativeSeed}).
${toneRule}
${CREATOR_ETHICS_AND_POLICY_RULE}

Các câu thoại ngay trước đó vừa nói:
${tailCtx}

NHIỆM VỤ:
- Viết tiếp nối liền mạch từ câu cuối trên đúng ${partNeed} câu lời thoại MỚI HOÀN TOÀN (mỗi câu ${wordPace}), đào sâu ví dụ đời thực / phân tích góc khuất / bước ngoặt mới, TUYỆT ĐỐI KHÔNG lặp lại ý đã nói ở trên.${isLast ? '\n- Cảnh cuối cùng chốt lại thông điệp đắt giá và CTA mời khán giả bình luận/theo dõi.' : '\n- Chưa viết CTA kết video vì vẫn còn phần tiếp theo.'}
Trả về JSON object với trường "scenes" là mảng ${partNeed} chuỗi lời thoại tiếng Việt.`;

                const schema = isFirst
                    ? {
                          type: 'OBJECT',
                          properties: {
                              title: { type: 'STRING' },
                              scenes: { type: 'ARRAY', items: { type: 'STRING' } },
                              caption: { type: 'STRING' },
                              hashtags: { type: 'STRING' }
                          },
                          required: ['title', 'scenes', 'caption', 'hashtags']
                      }
                    : {
                          type: 'OBJECT',
                          properties: {
                              scenes: { type: 'ARRAY', items: { type: 'STRING' } }
                          },
                          required: ['scenes']
                      };

                const payload = {
                    contents: [{ parts: [{ text: partPrompt }] }],
                    generationConfig: { temperature: 1.03, topP: 0.95, responseMimeType: 'application/json', responseSchema: schema }
                };

                const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 50000 });
                const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
                const parsed = safeExtractJsonFromText(raw);
                if (!parsed || !Array.isArray(parsed.scenes) || parsed.scenes.length < 2) {
                    if (allScenes.length >= 6) break;
                    throw new ApiError('INVALID_JSON', `AI chưa trả về đủ phân cảnh ở phần ${partIdx + 1}/${totalParts}.`);
                }
                if (isFirst) {
                    resolvedTitle = String(parsed.title || cleanKw).trim();
                    resolvedCaption = String(parsed.caption || '').trim();
                    resolvedHashtags = String(parsed.hashtags || '').trim();
                }
                parsed.scenes.slice(0, partNeed).forEach((s) => {
                    const clean = String(s || '').trim();
                    if (clean) allScenes.push(clean);
                });
            }

            const out = {
                title: resolvedTitle,
                scenes: allScenes.slice(0, count),
                caption: resolvedCaption,
                hashtags: resolvedHashtags,
                fullPost: [resolvedCaption, resolvedHashtags].filter(Boolean).join('\n\n').trim()
            };
            recordCreativeItems([out.title, out.scenes[0]]);
            return out;
        });
    }

    async function generateRealisticVisualPrompts({ title, sceneTexts, signal }) {
        const cleanTexts = (sceneTexts || []).map((t) => String(t || '').trim()).filter(Boolean);
        const creativeSeed = createCreativeToken();

        return dedupedCall(`prompts-v2:${creativeSeed}`, async () => {
            const prompt = `You are a Viral Reels Visual Director in Vietnam (session ${creativeSeed}). Given a vertical 9:16 video titled "${title}" and ${cleanTexts.length} Vietnamese narration segments, write ${cleanTexts.length} distinct English image prompts (1 per segment).
CRITICAL RULES:
- Every prompt MUST visually depict the EXACT specific situation, objects, setting, emotion, and action described in its corresponding narration segment!
- Vary camera angles (extreme close-up POV hands, over-the-shoulder desk view, wide atmospheric room, moody night lighting, sunlit cafe, bustling office) so NO two consecutive scenes look repetitive!
- Include authentic Vietnamese daily life / office / street details. Vertical 9:16 framing, crisp clarity, NO random text/watermarks.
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
            const raw = result?.candidates?.[0]?.content?.parts?.[0]?.text;
            const parsed = safeExtractJsonFromText(raw);
            if (!Array.isArray(parsed) || parsed.length < cleanTexts.length) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về đủ gợi ý khung hình cho từng cảnh.');
            }
            return parsed.slice(0, cleanTexts.length);
        });
    }

    // Generate distinct English real-world search queries (specific + broad fallback) per spoken beat for real photos/videos
    async function generateRealSceneSearchQueries({ title, beatTexts, signal }) {
        const cleanBeats = (beatTexts || []).map((b) => String(b || '').trim()).filter(Boolean);
        if (cleanBeats.length === 0) return [];
        const creativeSeed = createCreativeToken();

        return dedupedCall(`real-queries-v1:${creativeSeed}`, async () => {
            const prompt = `You are a Documentary & Reels Film Researcher finding REAL-LIFE PHOTOGRAPHS and LIVE-ACTION CLIPS (real people, real streets, real kitchens, real nature — NEVER cartoons or diagrams, session ${creativeSeed}).
Video topic: "${title}"
Spoken Vietnamese beats:
${cleanBeats.map((s, idx) => `${idx + 1}. "${s}"`).join('\n')}

Return a JSON ARRAY of EXACTLY ${cleanBeats.length} objects in order:
- specificQuery: 3 to 5 crisp English photography keywords depicting REAL people/action/location for THAT exact beat (e.g. "person running sunrise city park", "chef cooking wok flame kitchen", "doctor smiling clinic stethoscope", "person counting cash money table"). MUST depict real humans or real environments; NEVER repeat the same subject across consecutive beats!
- broadQuery: 2 simple English fallback keywords (e.g. "morning runner", "asian kitchen", "medical clinic", "saving money").
- focusTag: Optional short 1-3 word Vietnamese keyword highlight from the beat (<= 16 chars), or "".`;

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 0.94,
                    topP: 0.95,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'ARRAY',
                        items: {
                            type: 'OBJECT',
                            properties: {
                                specificQuery: { type: 'STRING' },
                                broadQuery: { type: 'STRING' },
                                focusTag: { type: 'STRING' }
                            },
                            required: ['specificQuery', 'broadQuery', 'focusTag']
                        }
                    }
                }
            };

            try {
                const result = await fetchTextWithFallback(payload, { signal });
                const raw = result?.candidates?.[0]?.content?.parts?.[0]?.text;
                const parsed = safeExtractJsonFromText(raw);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    return cleanBeats.map((b, idx) => {
                        const item = parsed[idx] || {};
                        return {
                            specificQuery: String(item.specificQuery || `${title} ${b}`).trim().slice(0, 72),
                            broadQuery: String(item.broadQuery || title || b).trim().slice(0, 48),
                            focusTag: String(item.focusTag || '').trim().slice(0, 18)
                        };
                    });
                }
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                console.warn('Real scene query generator fallback:', err.message);
            }
            return cleanBeats.map((b) => ({
                specificQuery: `${title} ${b}`.trim().slice(0, 64),
                broadQuery: String(title || b || '').trim().slice(0, 48),
                focusTag: ''
            }));
        });
    }

    async function generateCartoonVisualPrompts({ title, beatTexts, storyboard, signal }) {
        const cleanTexts = (beatTexts || []).map((t) => String(t || '').trim()).filter(Boolean);
        if (cleanTexts.length === 0) return [];
        const creativeSeed = createCreativeToken();

        return dedupedCall(`cartoon-prompts-v1:${creativeSeed}`, async () => {
            const specs = cleanTexts
                .map((s, idx) => {
                    const sb = Array.isArray(storyboard) ? storyboard[idx] : null;
                    const hint = sb?.visualSubject ? ` (Scene focus: ${sb.visualSubject}, angle: ${sb.layout || 'medium shot'})` : '';
                    return `${idx + 1}. "${s}"${hint}`;
                })
                .join('\n');

            const prompt = `You are a 2D Cel-Shaded Animation Art Director creating prompts for Imagen / Nano Banana 2D cartoon frames (9:16 vertical Reels, creative session ${creativeSeed}).
Video title: "${title}"
Maintain consistent lead character styling across all frames (friendly modern young Vietnamese creator/office character, crisp clean #1e293b ink linework, flat cel-shading with soft highlights, cozy/modern palette matching clean 2D animated explainer videos).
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
            const raw = result?.candidates?.[0]?.content?.parts?.[0]?.text;
            const parsed = safeExtractJsonFromText(raw);
            if (!Array.isArray(parsed) || parsed.length < cleanTexts.length) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về đủ mô tả hoạt hình 2D cho từng cảnh.');
            }
            return parsed.slice(0, cleanTexts.length);
        });
    }

    async function generateGoogleFlowPrompts({ title = '', scenes = [], consistencyBible = '', tone = 'viral', signal } = {}) {
        const cleanScenes = (scenes || []).map((t) => String(t || '').trim());
        const nonEmptyCount = cleanScenes.filter(Boolean).length;
        if (nonEmptyCount === 0) return [];

        const creativeSeed = createCreativeToken();
        const bibleNote = String(consistencyBible || '').trim();
        const CHUNK_SIZE = 15;
        const results = new Array(cleanScenes.length);

        for (let start = 0; start < cleanScenes.length; start += CHUNK_SIZE) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const slice = cleanScenes.slice(start, start + CHUNK_SIZE);
            const numberedLines = slice
                .map((txt, localIdx) => `${start + localIdx + 1}. "${txt || title || 'Atmospheric establishing shot'}"`)
                .join('\n');

            const prompt = `You are a Cinematic AI Video Director crafting English prompts for Google Flow (Veo 3.1 Text-to-Video, vertical 9:16 Reels/Shorts, session ${creativeSeed}).
Video Title: "${title}"
Tone: "${tone}"
${bibleNote ? `Visual & Character Consistency Bible (MUST weave into relevant scenes so characters/environment stay cohesive): "${bibleNote}"` : 'Keep visual setting, Vietnamese everyday realism, and color grading cohesive across scenes.'}

Write EXACTLY ${slice.length} Google Flow Veo 3.1 video generation prompts (1 per narration line below).
STRICT RULES FOR EVERY PROMPT:
1. Write in vivid, natural cinematic English (45-85 words per prompt) describing: subject + concrete physical action/motion + setting + lighting + lens/camera movement + vertical 9:16 framing.
2. Depict the EXACT situation, emotion, and objects from the corresponding Vietnamese narration line. Vary camera angles (slow dolly-in, handheld medium close-up, over-the-shoulder, tracking shot, POV hands, shallow depth of field) so consecutive clips feel dynamically edited.
3. Explicitly avoid on-screen text, captions, watermarks, or split-screens ("no text, no subtitles, no watermark, vertical 9:16").
4. Keep motion physically realistic and suitable for a 5-8 second Veo 3.1 clip (single continuous shot, no jarring jump cuts inside one clip).

Narration lines:
${numberedLines}

Return a JSON ARRAY of EXACTLY ${slice.length} objects in order:
- veoPrompt: Full English Veo 3.1 prompt ready to paste into Google Flow.
- cameraMove: Short 2-4 word camera cue (e.g. "Slow Dolly In", "Handheld Close-Up", "Tracking Shot").
- durationHint: Recommended clip length ("5s" or "8s").`;

            const payload = {
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 0.88,
                    topP: 0.94,
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'ARRAY',
                        items: {
                            type: 'OBJECT',
                            properties: {
                                veoPrompt: { type: 'STRING' },
                                cameraMove: { type: 'STRING' },
                                durationHint: { type: 'STRING' }
                            },
                            required: ['veoPrompt', 'cameraMove', 'durationHint']
                        }
                    }
                }
            };

            const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 36000 });
            const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
            const parsed = safeExtractJsonFromText(raw);
            if (!Array.isArray(parsed) || parsed.length === 0) {
                throw new ApiError('INVALID_JSON', 'AI chưa trả về danh sách prompt Google Flow hợp lệ. Vui lòng thử lại.');
            }

            for (let i = 0; i < slice.length; i++) {
                const item = parsed[i] || {};
                const fallbackLine = slice[i] || title || 'Cinematic lifestyle scene';
                results[start + i] = {
                    veoPrompt:
                        String(item.veoPrompt || '').trim() ||
                        `Vertical 9:16 cinematic shot illustrating: ${fallbackLine}. Natural lighting, smooth slow dolly-in, realistic motion, 4k film grain, no text, no watermark.`,
                    cameraMove: String(item.cameraMove || 'Slow Dolly In').trim().slice(0, 28),
                    durationHint: String(item.durationHint || '5s').trim().slice(0, 8)
                };
            }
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

    async function dumpContentTo2DScenes({ rawContent, titleHint = '', mode = 'preserve', visualStyle = 'motion', layouts, backdrops, props, actions, effects, casts, sfxList, screenTypes, signal } = {}) {
        const cleanRaw = String(rawContent || '').trim();
        if (!cleanRaw) {
            throw new ApiError('EMPTY_CONTENT', 'Vui lòng dán nội dung có sẵn trước khi tách cảnh.');
        }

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

        const modeRule = mode === 'preserve'
            ? 'CHẾ ĐỘ GIỮ NGUYÊN CÂU CHỮ: Tuyệt đối giữ nguyên văn từng từ/ý trong bài gốc của người dùng (chỉ ngắt thành từng đoạn ngắn 6-16 từ ở các dấu phẩy/chấm/mạch ý để mỗi cảnh khớp nhịp giọng nói, KHÔNG bịa thêm ý ngoài).'
            : 'CHẾ ĐỘ CHUỐT MƯỢT REELS: Giữ nguyên 100% thông tin cốt lõi nhưng biên tập lại thành chuỗi câu văn nói ngắn 8-16 từ thật tự nhiên tương xứng độ dài bài gốc để đọc truyền cảm và khớp chuyển cảnh 2D/3D mượt mà.';

        const prompt = `Bạn là Tổng Đạo Diễn Hình Ảnh 2D & 3D Reels (mã sáng tạo ${creativeSeed}) chuyên chuyển đổi nội dung thành phân cảnh trực quan khớp từng câu nói.
Tiêu đề gợi ý: "${titleHint}"
Nội dung gốc của người dùng:
"""
${cleanRaw}
"""

NHIỆM VỤ:
${modeRule}
Trả về 1 đối tượng JSON gồm:
- "title": Tiêu đề ngắn gọn cực hút (tối đa 10 từ).
- "scenes": Mảng 6 đến 40 phân cảnh tương xứng độ dài nội dung gốc, mỗi cảnh gồm đầy đủ câu nói + TẤT CẢ chỉ đạo mỹ thuật do chính bạn sáng tạo từ ngữ cảnh câu nói:
  + text: Câu lời thoại cho cảnh này.
  + visualSubject: Mô tả ngắn vật thể/hành động chính (6-14 từ).
  + roleTag, focusTag, diagramData ({ leftLabel, rightLabel, badgeA, badgeB, highlightNum }).
  + palette: Bảng màu hex #RRGGBB bạn tự phối khớp tâm trạng câu nói ({ top, bot, floor, line, accent, wallTrim, dark }).
  + castProfile: Ngoại hình/trang phục nhân vật khớp ngữ cảnh câu nói ({ shirt, shirtShade, inner, hair, hairHi, style: parted|top-bun|spiky|high-bun|short, glasses, tie }).
  + world3d: Không gian & ánh sáng 3D cho câu nói này ({ envStyle, bgHex, fogHex, floorHex, rimHex, fillHex, accentHex, propShape, propColorHex, hostSuitHex, hostAccentHex }).
  + artTheme, layout, backdrop, transition, cast, action, stage2Action, characterMood, stage2Mood, screenType, phase2Effect, effect, sfx, props, crossOut.`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: 0.9,
                topP: 0.95,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        title: { type: 'STRING' },
                        scenes: {
                            type: 'ARRAY',
                            items: {
                                type: 'OBJECT',
                                properties: {
                                    text: { type: 'STRING' },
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
                                    characterMood: { type: 'STRING', enum: ['happy', 'shocked', 'thinking', 'sleepy'] },
                                    stage2Mood: { type: 'STRING', enum: ['happy', 'shocked', 'thinking', 'sleepy'] },
                                    screenType: { type: 'STRING', enum: screenList },
                                    phase2Effect: { type: 'STRING', enum: phase2List },
                                    effect: { type: 'STRING', enum: effectList },
                                    sfx: { type: 'STRING', enum: sfxOptions },
                                    props: { type: 'ARRAY', items: { type: 'STRING', enum: propList } },
                                    crossOut: { type: 'BOOLEAN' }
                                },
                                required: ['text', 'visualSubject', 'roleTag', 'focusTag', 'layout', 'backdrop', 'transition', 'cast', 'action', 'stage2Action', 'characterMood', 'stage2Mood', 'screenType', 'phase2Effect', 'effect', 'sfx', 'props', 'crossOut']
                            }
                        }
                    },
                    required: ['title', 'scenes']
                }
            }
        };

        const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 60000 });
        const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = safeExtractJsonFromText(raw);
        if (parsed && Array.isArray(parsed.scenes) && parsed.scenes.length >= 2) {
            const sliced = parsed.scenes.slice(0, 45);
            const beatTexts = sliced.map((s) => String(s.text || '').trim()).filter(Boolean);
            const resolvedTitle = String(parsed.title || titleHint || beatTexts[0] || '').trim();
            const normalizedBoard = sliced.map((item, idx) => normalizeAiSceneDirection(item, beatTexts[idx], caps));
            recordCreativeItems([resolvedTitle, beatTexts[0]]);
            return { title: resolvedTitle, scenes: beatTexts, storyboard: normalizedBoard };
        }
        throw new ApiError('INVALID_JSON', 'AI chưa tách được cấu trúc phân cảnh 2D từ nội dung này.');
    }

    function sanitizeAndWrapSvg(rawSvg, defaultViewBox = '0 0 540 960', defaultW = 540, defaultH = 960) {
        let s = String(rawSvg || '')
            .replace(/^```(?:svg|xml)?\s*/i, '')
            .replace(/```$/i, '')
            .trim();
        const match = s.match(/<svg[\s\S]*<\/svg>/i);
        if (!match) return '';
        s = match[0];

        // Strip anything that can execute JS or taint HTML5 <canvas>
        s = s
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
            .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
            .replace(/<image\b[^>]*\/?>/gi, '')
            .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
            .replace(/(?:href|xlink:href)\s*=\s*["']\s*(?:https?:|javascript:)[^"']*["']/gi, '')
            .replace(/url\(\s*["']?\s*(?:https?:|javascript:)[^)]*\)/gi, 'none');

        // Escape bare ampersands so SVG XML never fails to parse
        s = s.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');

        // Enforce explicit pixel dimensions on root <svg> (Safari/WebKit skips relative % SVGs in canvas.drawImage)
        s = s.replace(/^(<svg\b[^>]*>)/i, (openTag) => {
            let tag = openTag
                .replace(/\s+(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
            if (!/\bxmlns=/.test(tag)) {
                tag = tag.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
            }
            if (!/\bviewBox=/.test(tag)) {
                tag = tag.replace(/^<svg\b/i, `<svg viewBox="${defaultViewBox}"`);
            }
            return tag.replace(/^<svg\b/i, `<svg width="${defaultW}" height="${defaultH}"`);
        });

        // Reject malformed XML before turning into data:image/svg+xml
        if (typeof global.DOMParser !== 'undefined') {
            try {
                const doc = new global.DOMParser().parseFromString(s, 'image/svg+xml');
                if (doc.querySelector('parsererror')) return '';
            } catch (_) {
                return '';
            }
        }
        return s;
    }

    async function generateCustomPropSvgs({ title, beats, storyboard, signal } = {}) {
        const cleanBeats = (beats || []).map((b) => String(b?.text || b || '').trim()).filter(Boolean);
        if (cleanBeats.length === 0) return [];

        const subjects = cleanBeats.map((text, idx) => {
            const sb = Array.isArray(storyboard) ? storyboard[idx] : null;
            return sb && sb.visualSubject ? `${text} (Trọng tâm hình ảnh: ${sb.visualSubject})` : text;
        });

        const results = new Array(cleanBeats.length).fill(null);
        const missingIndices = [];
        cleanBeats.forEach((sc, idx) => {
            const key = `prop-svg-v4:${hashString(title + '|' + idx + '|' + sc + '|' + subjects[idx])}`;
            if (caches.images.has(key)) {
                results[idx] = caches.images.get(key);
            } else {
                missingIndices.push(idx);
            }
        });

        if (missingIndices.length === 0) return results;

        const visualMetaphorStyles = [
            'Pop-Art Comic Ink (nét viền mực đậm cá tính, màu tương phản mạnh vàng-cam-chàm, hiệu ứng tia chớp/chấm comic)',
            'Isometric 2.5D Diorama (góc nhìn khối 3D cắt lớp tinh xảo, đổ bóng mềm, chiều sâu không gian)',
            'Surreal Editorial Metaphor (ẩn dụ thị giác thông minh, ví dụ não phát sáng như bóng đèn, thời gian hóa thành tên lửa)',
            'Handcrafted Collage & Botanical Vector (nét hữu cơ mềm mại, mảng màu pastel rực rỡ, hình khối uốn lượn tự nhiên)',
            'Cyber-Tech Sci-Fi Blueprint (nét phát sáng neon cyan/tím trên chi tiết cơ khí/số hóa sắc sảo)',
            'Dynamic Manga Action Close-up (góc máy cận cảnh nghiêng góc 15 độ đầy kịch tính, bàn tay/biểu cảm phóng đại)'
        ];

        const buildScenePrompt = (indices) => {
            const itemLines = indices
                .map((idx) => {
                    const styleHint = visualMetaphorStyles[(hashString(title) + idx * 2) % visualMetaphorStyles.length];
                    return `- Cảnh ${idx + 1}/${cleanBeats.length} [Phong cách mỹ thuật RIÊNG: ${styleHint}]:
  + GIỌNG ĐỌC: "${cleanBeats[idx]}"
  + TRỌNG TÂM CẦN SÁNG TÁC: ${subjects[idx]}`;
                })
                .join('\n');
            return `Bạn là Giám Đốc Nghệ Thuật & Họa Sĩ 2D Đột Phá chuyên tạo TRẠNG THÁI CHUYỂN ĐỘNG 2 PHA (Stage 1 -> Stage 2) bằng Vector SVG trong suốt!
Tiêu đề video: "${title}".

NHIỆM VỤ SÁNG TÁC ĐỘC BẢN:
TUYỆT ĐỐI KHÔNG vẽ các biểu tượng rập khuôn nhàm chán (không lặp lại mấy hình tròn/thẻ chữ nhật đơn điệu). Với MỖI cảnh dưới đây, hãy tự sáng tác **2 hình SVG KHÁC NHAU RÕ RỆT** diễn tả sự biến đổi theo đúng vế đầu & vế sau của câu nói:
- \`stage1Svg\`: Hình vẽ VẾ ĐẦU (tình huống mở đầu / vấn đề / hành động ban đầu).
- \`stage2Svg\`: Hình vẽ VẾ SAU (bước ngoặt / phản ứng / giải pháp / ẩn dụ bất ngờ khi câu nói chuyển ý).
${itemLines}

YÊU CẦU KỸ THUẬT SVG NGHIÊM NGẶT:
1. Trả về mảng JSON đúng ${indices.length} object theo thứ tự: \`[ { "stage1Svg": "<svg...>...</svg>", "stage2Svg": "<svg...>...</svg>" } ]\`.
2. Mỗi chuỗi SVG dùng \`viewBox="0 0 340 340" width="340" height="340"\` hợp lệ XML.
3. NỀN TRONG SUỐT 100%: TUYỆT ĐỐI KHÔNG vẽ khung nền vuông phủ toàn bộ 340x340! Mọi chi tiết nằm gọn trong vùng giữa (x: 20..320, y: 20..320).
4. MỖI HÌNH PHẢI GIÀU SÁNG TẠO (18-36 path/circle/polygon có phối màu sáng-tối có gu, góc nghiêng & hình khối táo bạo, ẩn dụ hình ảnh thông minh đúng nghĩa đen & nghĩa bóng câu nói).
5. TUYỆT ĐỐI KHÔNG dùng thẻ <text>, <image>, <foreignObject>, <script>; ký tự "&" phải viết là "&amp;".`;
        };

        const storeSceneItem = (sceneIdx, item) => {
            const raw1 = typeof item === 'string' ? item : (item?.stage1Svg || item?.svg || '');
            const raw2 = typeof item === 'object' && item ? (item.stage2Svg || '') : '';
            const clean1 = sanitizeAndWrapSvg(raw1, '0 0 340 340', 340, 340);
            const clean2 = sanitizeAndWrapSvg(raw2, '0 0 340 340', 340, 340);
            if (!clean1) return false;
            const entry = {
                stage1Url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean1)}`,
                stage2Url: clean2 ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean2)}` : ''
            };
            results[sceneIdx] = entry;
            const key = `prop-svg-v4:${hashString(title + '|' + sceneIdx + '|' + cleanBeats[sceneIdx] + '|' + subjects[sceneIdx])}`;
            caches.images.set(key, entry);
            return true;
        };

        const fetchSvgChunk = async (indices) => {
            const payload = {
                contents: [{ parts: [{ text: buildScenePrompt(indices) }] }],
                generationConfig: {
                    responseMimeType: 'application/json',
                    responseSchema: {
                        type: 'ARRAY',
                        items: {
                            type: 'OBJECT',
                            properties: {
                                stage1Svg: { type: 'STRING' },
                                stage2Svg: { type: 'STRING' }
                            },
                            required: ['stage1Svg', 'stage2Svg']
                        }
                    }
                }
            };
            const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 24000, maxAttempts: 2 });
            const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
            const parsed = safeExtractJsonFromText(raw);
            const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.svgs) ? parsed.svgs : null;
            if (Array.isArray(list)) {
                indices.forEach((sceneIdx, pos) => {
                    storeSceneItem(sceneIdx, list[pos]);
                });
            }
        };

        let abortBatch = false;
        const BATCH_SIZE = 2;
        for (let b = 0; b < missingIndices.length && !abortBatch; b += BATCH_SIZE) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const chunkIndices = missingIndices.slice(b, b + BATCH_SIZE);
            try {
                await fetchSvgChunk(chunkIndices);
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                console.warn('Custom scene SVG batch skipped:', err.message);
                if (err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED' || err.code === 'TIMEOUT' || err.code === 'NETWORK_ERROR') {
                    abortBatch = true;
                }
            }
        }

        // Single-beat retry pass ONLY if batch loop didn't hit rate-limit/timeout
        const stillMissing = abortBatch ? [] : missingIndices.filter((idx) => !results[idx]).slice(0, 4);
        for (const idx of stillMissing) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            try {
                await fetchSvgChunk([idx]);
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                console.warn(`Scene SVG single retry skipped (${idx + 1}):`, err.message);
                if (err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED') break;
            }
        }

        return results;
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
            const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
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

    async function generateCustomSceneSvgs({ title, scenes, tone = 'viral', onProgress = null, signal } = {}) {
        const cleanScenes = (scenes || []).map((t) => String(t || '').trim()).filter(Boolean);
        if (cleanScenes.length === 0) return [];

        const results = new Array(cleanScenes.length).fill('');
        const missingIndices = [];
        cleanScenes.forEach((sc, idx) => {
            const key = `svg:${tone}:${hashString(title + '|' + idx + '|' + sc)}`;
            if (caches.images.has(key)) {
                results[idx] = caches.images.get(key);
            } else {
                missingIndices.push(idx);
            }
        });

        if (missingIndices.length === 0) {
            if (onProgress) onProgress(cleanScenes.length, cleanScenes.length);
            return results;
        }

        const BATCH_SIZE = 2;
        let doneCount = cleanScenes.length - missingIndices.length;
        if (onProgress) onProgress(doneCount, cleanScenes.length);

        const palettes = [
            'Warm Cream & Emerald (#fef3c7, #10b981, #1e293b)',
            'Midnight Indigo & Neon Amber (#0f172a, #312e81, #fbbf24)',
            'Soft Sage Mint & Terracotta (#dcfce7, #ea580c, #0f172a)',
            'Sky Blue & Coral Red (#e0f2fe, #e11d48, #1e293b)',
            'Warm Sunset Peach & Deep Purple (#ffedd5, #7c3aed, #1e293b)',
            'Crisp Editorial Slate & Gold (#f1f5f9, #eab308, #0f172a)'
        ];

        let svgRateLimited = false;
        for (let b = 0; b < missingIndices.length && !svgRateLimited; b += BATCH_SIZE) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const chunkIndices = missingIndices.slice(b, b + BATCH_SIZE);
            const cameraAngles = [
                'Góc nhìn toàn cảnh Isometric 2.5D từ trên chéo xuống',
                'Góc cận cảnh POV đôi tay & vật thể chính đầy kịch tính',
                'Bố cục chia đôi đường chéo Pop-Art (tương phản Trước vs Sau)',
                'Góc thấp ngước lên hoành tráng với tia sáng ngược chiều',
                'Khung truyện tranh đa lớp (Manga action panels + hiệu ứng tốc độ)',
                'Cảnh ẩn dụ siêu thực tinh tế (vật thể biến hóa kích thước phóng đại)'
            ];
            const sceneSpecs = chunkIndices
                .map((idx) => {
                    const prevHint = idx > 0 ? `(Cảnh trước: "${cleanScenes[idx - 1].slice(0, 50)}")` : '';
                    const angleHint = cameraAngles[(hashString(title) + idx) % cameraAngles.length];
                    return `- Cảnh ${idx + 1}/${cleanScenes.length} [Bắt buộc góc máy: ${angleHint} | Bảng màu: ${palettes[idx % palettes.length]}]: "${cleanScenes[idx]}" ${prevHint}`;
                })
                .join('\n');

            const prompt = `Bạn là họa sĩ minh họa Vector 2D chuyên nghiệp (phong cách Editorial Flat Illustration hiện đại, sinh động như video giải thích triệu view).
Tiêu đề video: "${title}" (Phong cách: ${tone}).
Hãy vẽ ${chunkIndices.length} bức tranh SVG ĐỘC BẢN, KHÁC BIỆT HOÀN TOÀN VỀ BỐ CỤC, GÓC MÁY VÀ MÀU SẮC, minh họa CHÍNH XÁC từng chi tiết câu nói dưới đây:
${sceneSpecs}

YÊU CẦU KỸ THUẬT SVG NGHIÊM NGẶT:
1. Mỗi phần tử trả về là 1 chuỗi <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 960" width="540" height="960">...</svg> hợp lệ XML.
2. Vẽ CHI TIẾT & SÁT NGỮ CẢNH: Vẽ đúng bối cảnh (phòng ngủ tối có điện thoại, màn hình code sập server, tô cơm nhà, chai nhựa đựng hành trong ngăn đá, tin nhắn sếp, ví tiền, quầy cafe, biểu đồ sụt giảm...), có chiều sâu (nền gradient, ánh sáng, đổ bóng mềm, nhân vật đang thực hiện đúng hành động & biểu cảm rõ nét).
3. TUYỆT ĐỐI KHÔNG VIẾT CHỮ (<text>) HAY NHÃN TIẾNG VIỆT LÊN TRANH: Kể chuyện 100% bằng hình ảnh, hành động nhân vật và biểu tượng trực quan; KHÔNG vẽ chữ cái, bảng chữ hay phụ đề vào trong SVG.
4. MỖI CẢNH PHẢI ĐỔI GÓC MÁY & Ý TƯỞNG: Ví dụ cảnh 1 cận cảnh nhân vật gõ laptop, cảnh 2 toàn cảnh căn phòng, cảnh 3 so sánh trước/sau, cảnh 4 nhân vật ăn mừng... TUYỆT ĐỐI KHÔNG lặp 1 kiểu bố cục!
5. TUYỆT ĐỐI KHÔNG dùng <image>, <foreignObject>, <script>, URL ngoài hay CSS phức tạp; mọi ký tự "&" phải viết là "&amp;".`;

            try {
                const payload = {
                    contents: [{ parts: [{ text: prompt }] }],
                    generationConfig: {
                        responseMimeType: 'application/json',
                        responseSchema: {
                            type: 'ARRAY',
                            items: { type: 'STRING' }
                        }
                    }
                };
                const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 24000, maxAttempts: 2 });
                const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
                const parsed = safeExtractJsonFromText(raw);
                const svgList = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.svgs) ? parsed.svgs : null;
                if (Array.isArray(svgList)) {
                    chunkIndices.forEach((sceneIdx, pos) => {
                        const clean = sanitizeAndWrapSvg(svgList[pos]);
                        if (clean) {
                            const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`;
                            results[sceneIdx] = dataUrl;
                            const key = `svg:${tone}:${hashString(title + '|' + sceneIdx + '|' + cleanScenes[sceneIdx])}`;
                            caches.images.set(key, dataUrl);
                        }
                    });
                }
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                console.warn('Batch SVG generation fallback:', err.message);
                if (err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED' || err.code === 'TIMEOUT' || err.code === 'NETWORK_ERROR') {
                    svgRateLimited = true;
                }
            }

            doneCount += chunkIndices.length;
            if (onProgress) onProgress(doneCount, cleanScenes.length);
        }

        // Single-scene retry ONLY when not rate-limited/stalled and <= 4 missed
        const stillMissing = svgRateLimited ? [] : missingIndices.filter((idx) => !results[idx]).slice(0, 4);
        for (const idx of stillMissing) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            try {
                const retryPrompt = `Vẽ ĐÚNG 1 tranh minh họa SVG 2D (viewBox="0 0 540 960", width="540", height="960") hợp lệ XML, phong cách Flat Editorial sinh động, KHÔNG dùng <text>, khớp 100% câu nói: "${cleanScenes[idx]}" (Video: "${title}"). Bảng màu: ${palettes[idx % palettes.length]}. Trả về mảng JSON đúng 1 phần tử [ "<svg...>...</svg>" ].`;
                const payload = {
                    contents: [{ parts: [{ text: retryPrompt }] }],
                    generationConfig: {
                        responseMimeType: 'application/json',
                        responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
                    }
                };
                const res = await fetchTextWithFallback(payload, { signal, timeoutMs: 24000, maxAttempts: 2 });
                const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
                const parsed = safeExtractJsonFromText(raw);
                const svgCandidate = Array.isArray(parsed) ? parsed[0] : (typeof parsed?.svg === 'string' ? parsed.svg : raw);
                const clean = sanitizeAndWrapSvg(svgCandidate);
                if (clean) {
                    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`;
                    results[idx] = dataUrl;
                    const key = `svg:${tone}:${hashString(title + '|' + idx + '|' + cleanScenes[idx])}`;
                    caches.images.set(key, dataUrl);
                }
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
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
                    const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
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

    async function fetchSceneTtsPcm({ text, voiceName, ttsModel, signal }) {
        const cleanText = String(text || '').trim();
        const voice = voiceName || 'Aoede';
        const targetModel = ttsModel || MODELS.TTS;
        const cacheKey = `tts:${targetModel}:${voice}:${hashString(cleanText)}`;

        if (caches.ttsPcm.has(cacheKey)) {
            return { buffer: caches.ttsPcm.get(cacheKey), fromCache: true, rateLimited: false };
        }

        return dedupedCall(cacheKey, async () => {
            try {
                // Gemini 3.8 TTS treats text strictly as verbatim transcript (no instruction prefix)
                const payload = {
                    contents: [
                        {
                            parts: [
                                {
                                    text: cleanText
                                }
                            ]
                        }
                    ],
                    generationConfig: {
                        responseModalities: ['AUDIO'],
                        speechConfig: {
                            voiceConfig: {
                                prebuiltVoiceConfig: { voiceName: voice }
                            }
                        }
                    }
                };

                const result = await fetchGeminiWithRetry(targetModel, payload, { signal });
                const part = result?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
                if (part?.inlineData?.data) {
                    const pcmBuffer = base64ToArrayBuffer(part.inlineData.data);
                    caches.ttsPcm.set(cacheKey, pcmBuffer);
                    return { buffer: pcmBuffer, mimeType: part.inlineData.mimeType || 'audio/wav', fromCache: false, rateLimited: false };
                }
            } catch (err) {
                if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                const isRateLimited = err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED' || err.status === 429;
                console.warn('TTS fallback used:', err.message);
                return { buffer: null, fromCache: false, rateLimited: isRateLimited, errorReason: err.message };
            }
            return { buffer: null, fromCache: false, rateLimited: false };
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
            try {
                // Gemini 3.8 TTS strictly expects clean verbatim transcript (zero prompt wrapper!)
                const formattedBody = cleanTexts
                    .map((t) => (/[.!?…]$/.test(t) ? t : `${t}.`))
                    .join('\n\n');

                const payload = {
                    contents: [
                        {
                            parts: [
                                {
                                    text: formattedBody
                                }
                            ]
                        }
                    ],
                    generationConfig: {
                        responseModalities: ['AUDIO'],
                        speechConfig: {
                            voiceConfig: {
                                prebuiltVoiceConfig: { voiceName: voice }
                            }
                        }
                    }
                };

                const result = await fetchGeminiWithRetry(targetModel, payload, { signal, timeoutMs: Number(timeoutMs) || 55000 });
                const part = result?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
                if (part?.inlineData?.data) {
                    const pcmBuffer = base64ToArrayBuffer(part.inlineData.data);
                    const mimeType = part.inlineData.mimeType || 'audio/wav';
                    caches.ttsPcm.set(cacheKey, { buffer: pcmBuffer, mimeType });
                    return { buffer: pcmBuffer, mimeType, fromCache: false, rateLimited: false };
                }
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

            // 2. If REST TTS quota exhausted or dropped chunk, recover seamlessly via Live WebSocket (unlimited RPD)
            if (!res?.buffer && typeof global.WebSocket === 'function') {
                try {
                    const combinedParagraph = g.texts
                        .map((t) => (/[.!?…]$/.test(t) ? t : `${t}.`))
                        .join(' ');
                    const liveFallback = await fetchBatchLiveTtsPcm({
                        texts: [combinedParagraph],
                        voiceName,
                        model: MODELS.LIVE_38,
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

    async function fetchSceneImageDataUrl({ promptText, signal }) {
        const cacheKey = `img:${hashString(promptText)}`;
        if (caches.images.has(cacheKey)) {
            return { dataUrl: caches.images.get(cacheKey), fromCache: true, rateLimited: false };
        }

        return dedupedCall(cacheKey, async () => {
            const modelsToTry = [MODELS.IMAGE_PRIMARY, MODELS.IMAGE_FALLBACK];
            let hitRateLimit = false;

            for (const modelName of modelsToTry) {
                if (signal && signal.aborted) {
                    throw new DOMException('Aborted', 'AbortError');
                }
                try {
                    const payload = {
                        contents: [{ role: 'user', parts: [{ text: promptText }] }],
                        generationConfig: {
                            responseModalities: ['IMAGE'],
                            ...(modelName === MODELS.IMAGE_PRIMARY ? { imageConfig: { aspectRatio: '9:16' } } : {})
                        }
                    };

                    const result = await fetchGeminiWithRetry(modelName, payload, { signal });
                    const part = result?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
                    const base64Data = part?.inlineData?.data;
                    const mimeType = part?.inlineData?.mimeType || 'image/png';
                    if (base64Data) {
                        const dataUrl = `data:${mimeType};base64,${base64Data}`;
                        caches.images.set(cacheKey, dataUrl);
                        return { dataUrl, fromCache: false, rateLimited: false };
                    }
                } catch (err) {
                    if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                    if (err.code === 'RATE_LIMITED' || err.code === 'QUOTA_EXHAUSTED' || err.status === 429) {
                        hitRateLimit = true;
                        console.warn(`Image model ${modelName} rate-limited:`, err.message);
                        break;
                    } else {
                        console.warn(`Image model ${modelName} skipped:`, err.message);
                    }
                }
            }
            return { dataUrl: null, fromCache: false, rateLimited: hitRateLimit };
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
            throw new ApiError('INVALID_API_KEY', 'Bạn chưa nhập Gemini API Key Free để tạo giọng đọc Live.');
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
        const liveModel = model || MODELS.LIVE_38;

        const results = new Array(cleanTexts.length).fill(null);
        const resultMimeTypes = new Array(cleanTexts.length).fill('audio/pcm;rate=24000');
        const missingIndices = [];

        cleanTexts.forEach((text, i) => {
            const cacheKey = `live-v2:${liveModel}:${voice}:${hashString(text)}`;
            if (caches.ttsPcm.has(cacheKey)) {
                const cached = caches.ttsPcm.get(cacheKey);
                results[i] = cached?.buffer || cached;
                resultMimeTypes[i] = cached?.mimeType || 'audio/pcm;rate=24000';
                if (onSceneDone) onSceneDone(i, results[i], true);
            } else {
                missingIndices.push(i);
            }
        });

        if (missingIndices.length === 0) {
            return { buffers: results, mimeTypes: resultMimeTypes, errorReason: '' };
        }

        // Keep WebSocket sessions cohesive (up to 6 chapters) to minimize speaker shifts across reconnects
        const MAX_TURNS_PER_SESSION = 6;
        let lastError = '';
        for (let offset = 0; offset < missingIndices.length; offset += MAX_TURNS_PER_SESSION) {
            if (signal && signal.aborted) {
                throw new DOMException('Aborted', 'AbortError');
            }
            const chunkIdxList = missingIndices.slice(offset, offset + MAX_TURNS_PER_SESSION);
            const chunkTexts = chunkIdxList.map((idx) => cleanTexts[idx]);
            const sessionRes = await fetchLiveSessionChunk({
                texts: chunkTexts,
                voiceName: voice,
                model: liveModel,
                signal,
                onChunkDone: (localIdx, buf, mimeType) => {
                    const globalIdx = chunkIdxList[localIdx];
                    results[globalIdx] = buf;
                    resultMimeTypes[globalIdx] = mimeType || 'audio/pcm;rate=24000';
                    const cacheKey = `live-v2:${liveModel}:${voice}:${hashString(cleanTexts[globalIdx])}`;
                    caches.ttsPcm.set(cacheKey, { buffer: buf, mimeType: resultMimeTypes[globalIdx] });
                    if (onSceneDone) onSceneDone(globalIdx, buf, false);
                }
            });
            if (sessionRes.errorReason) {
                lastError = sessionRes.errorReason;
            }
        }

        return { buffers: results, mimeTypes: resultMimeTypes, errorReason: lastError };
    }

    async function generateSocialCaption({
        title = '',
        scenes = [],
        tone = 'viral',
        existingHashtags = '',
        forceRefresh = true,
        signal
    } = {}) {
        const cleanTitle = String(title || '').trim();
        const cleanScenes = (Array.isArray(scenes) ? scenes : [])
            .map((s) => String(s || '').trim())
            .filter(Boolean);

        const creativeSeed = createCreativeToken();
        const antiRepeat = buildAntiRepeatClause();
        const toneRule = TONE_GUIDES[tone] || TONE_GUIDES.viral;
        const prompt = `Bạn là chuyên gia Social Media Manager chuyên tối ưu Caption & Hashtag cho Facebook Reels, TikTok và YouTube Shorts tại Việt Nam (mã sáng tạo ${creativeSeed}).
Dựa vào video dưới đây, hãy viết 1 bài đăng HOÀN TOÀN MỚI MẺ và khác biệt để người dùng copy dán đăng ngay:
- Tiêu đề video: "${cleanTitle}"
- Tóm tắt lời thoại các cảnh:
${cleanScenes.map((s, i) => `${i + 1}. ${s}`).join('\n')}
- Phong cách: ${toneRule}
${antiRepeat}

YÊU CẦU ĐẦU RA:
1. "caption": Đúng 2–4 đoạn ngắn dễ đọc trên điện thoại:
   - Dòng 1: Câu mở cực hút / đánh đúng tim đen + 1-2 emoji phù hợp.
   - Dòng 2: Điểm nhấn giá trị hoặc câu chuyện trong video (ngắn gọn, KHÔNG tiết lộ hết đoạn kết để người xem xem hết video).
   - Dòng 3: Câu hỏi CTA ngắn kích thích người xem bình luận, tag bạn bè hoặc lưu video.
2. "hashtags": 6–8 hashtag tiếng Việt KHÔNG DẤU gắn sát đúng ngành/chủ đề video + hashtag khám phá, cách nhau bằng dấu cách.`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: 1.02,
                topP: 0.95,
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'OBJECT',
                    properties: {
                        caption: { type: 'STRING' },
                        hashtags: { type: 'STRING' }
                    },
                    required: ['caption', 'hashtags']
                }
            }
        };
        const res = await fetchTextWithFallback(payload, { signal });
        const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = safeExtractJsonFromText(raw);
        if (!parsed?.caption || !parsed?.hashtags) {
            throw new ApiError('INVALID_JSON', 'AI chưa trả về Caption và Hashtag hợp lệ.');
        }
        const normalizedTags = String(parsed.hashtags)
            .split(/\s+/)
            .filter(Boolean)
            .map((t) => (t.startsWith('#') ? t : `#${t}`))
            .join(' ');
        const caption = String(parsed.caption).trim();
        const result = {
            caption,
            hashtags: normalizedTags,
            fullPost: `${caption}\n\n${normalizedTags}`.trim()
        };
        recordCreativeItems([caption.split('\n')[0]]);
        return result;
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
        if (niche === 'finance' || /lừa đảo|cảnh báo|ngân hàng|otp/.test(lower)) return /lừa đảo|cảnh báo/.test(lower) ? 'warning' : 'finance';
        if (niche === 'health' || /sức khỏe|ngủ|dinh dưỡng|bác sĩ|y tế/.test(lower)) return 'reminder';
        if (/văn phòng|lương|việc làm|nhân sự|công sở/.test(lower)) return 'office';
        return 'lifehack';
    }

    async function fetchPublicRssTrends({ niche = 'all', signal } = {}) {
        const gnewsMap = {
            all: 'https://news.google.com/rss?hl=vi&gl=VN&ceid=VN:vi',
            tech: 'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=vi&gl=VN&ceid=VN:vi',
            finance: 'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=vi&gl=VN&ceid=VN:vi',
            health: 'https://news.google.com/rss/headlines/section/topic/HEALTH?hl=vi&gl=VN&ceid=VN:vi',
            social: 'https://news.google.com/rss/search?q=xu+h%C6%B0%E1%BB%9Bng+vi%E1%BB%87t+nam+h%C3%B4m+nay&hl=vi&gl=VN&ceid=VN:vi'
        };
        const vnexpressMap = {
            all: 'https://vnexpress.net/rss/tin-moi-nhat.rss',
            tech: 'https://vnexpress.net/rss/so-hoa.rss',
            finance: 'https://vnexpress.net/rss/kinh-doanh.rss',
            health: 'https://vnexpress.net/rss/suc-khoe.rss',
            social: 'https://vnexpress.net/rss/doi-song.rss'
        };

        const feedUrls = [gnewsMap[niche] || gnewsMap.all, vnexpressMap[niche] || vnexpressMap.all];

        for (const rssUrl of feedUrls) {
            // 1. Primary CORS JSON bridge (no API key needed)
            try {
                const apiUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rssUrl)}`;
                const res = await fetchWithTimeout(apiUrl, { method: 'GET' }, 8000, signal);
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
                            .filter((x) => x.rawTitle && quickLocalPolicyScan(`${x.rawTitle} ${x.desc}`).status === 'safe')
                            .slice(0, 6);
                        if (cleanItems.length > 0) return cleanItems;
                    }
                }
            } catch (err) {
                if (err.name === 'AbortError') throw err;
            }

            // 2. XML CORS fallback via allorigins
            if (typeof global.DOMParser !== 'undefined') {
                try {
                    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(rssUrl)}`;
                    const res = await fetchWithTimeout(proxyUrl, { method: 'GET' }, 8000, signal);
                    if (res.ok) {
                        const xmlText = await res.text();
                        const doc = new global.DOMParser().parseFromString(xmlText, 'text/xml');
                        const nodes = Array.from(doc.querySelectorAll('item')).slice(0, 8);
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
                            .filter((x) => x.rawTitle && quickLocalPolicyScan(`${x.rawTitle} ${x.desc}`).status === 'safe')
                            .slice(0, 6);
                        if (parsed.length > 0) return parsed;
                    }
                } catch (err) {
                    if (err.name === 'AbortError') throw err;
                }
            }
        }
        return [];
    }

    function buildRawRssTrendCards(rssItems, niche, todayIso, todayDisplay) {
        return rssItems.slice(0, 4).map((it, idx) => {
            const summary = it.desc.length > 170 ? `${it.desc.slice(0, 167)}...` : it.desc;
            const cleanTitle = it.rawTitle.length > 95 ? `${it.rawTitle.slice(0, 92)}...` : it.rawTitle;
            return {
                id: `trend-rss-${todayIso}-${niche}-${idx}`,
                dateDisplay: todayDisplay,
                title: cleanTitle,
                category: pickCategoryFromNewsText(`${cleanTitle} ${summary}`, niche),
                factSummary: summary,
                sourceNote: it.publisher || 'RSS News',
                hook: cleanTitle,
                scenes: summary && summary !== cleanTitle ? [cleanTitle, summary] : [cleanTitle],
                hashtags: '',
                sources: /^https?:\/\//i.test(it.url) ? [{ title: it.publisher || cleanTitle.slice(0, 50), url: it.url }] : [],
                grounded: true,
                sourceType: 'rss-free'
            };
        });
    }

    async function fetchDailyTrendsAndNews({ niche = 'all', forceRefresh = false, signal } = {}) {
        const now = new Date();
        const todayIso = now.toISOString().slice(0, 10);
        const todayDisplay = now.toLocaleDateString('vi-VN', {
            weekday: 'long',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        });

        const nicheMap = {
            all: 'tin tức nổi bật, xu hướng đời sống, công nghệ và mạng xã hội tại Việt Nam',
            tech: 'tin tức công nghệ mới, AI, bảo mật mạng và tiện ích số nổi bật tại Việt Nam và thế giới',
            finance: 'tin tức kinh tế, tiêu dùng thông minh, tài chính cá nhân và cảnh báo lừa đảo tại Việt Nam',
            health: 'xu hướng sức khỏe đời sống, dinh dưỡng, thói quen tốt và lời khuyên y tế chính thống',
            social: 'trend sáng tạo nội dung, văn hóa công sở, nghề nghiệp và kỹ năng sống giới trẻ Việt Nam'
        };
        const topicLabel = nicheMap[niche] || nicheMap.all;
        const creativeSeed = createCreativeToken();
        const antiRepeat = buildAntiRepeatClause();
        const dedupKey = `daily-trends:${todayIso}:${niche}:${forceRefresh ? creativeSeed : 'initial'}`;

        const prompt = `Hôm nay là ${todayDisplay} (ngày ${todayIso}, phiên ${creativeSeed}).
Hãy sử dụng Google Search để tìm ĐÚNG 4 tin tức hoặc xu hướng CÓ THẬT, MỚI NHẤT trong tuần/ngày hôm nay liên quan tới: ${topicLabel}.
TUYỆT ĐỐI KHÔNG bịa đặt sự kiện hay số liệu; chỉ đưa tin đã được báo chí / nguồn uy tín công bố và an toàn với Chính sách Cộng đồng Facebook Reels / TikTok / YouTube Shorts (tránh tin giật gân sai lệch, tránh nội dung nhạy cảm/cấm).${antiRepeat}

Trả về DUY NHẤT 1 mảng JSON hợp lệ (không giải thích thêm) gồm 4 phần tử, mỗi phần tử có đúng các trường:
- "title": Tiêu đề kịch bản Reels ngắn gọn, thu hút nhưng trung thực sự thật.
- "category": Chọn đúng 1 trong ["office", "career", "finance", "humor", "lifehack", "warning", "reminder", "music", "vlog", "bts"].
- "factSummary": Tóm tắt ngắn 1-2 câu sự thật cốt lõi đã kiểm chứng (có ngày/bối cảnh thật).
- "sourceNote": Tên nguồn báo chí / tổ chức phát hành tin nếu thấy từ kết quả tìm kiếm.
- "hook": Câu mở đầu Reels 3 giây tự nhiên, KHÔNG bịa số liệu giả.
- "scenes": Mảng 6 câu lời thoại ngắn (8–16 từ/câu) sẵn sàng dựng hoạt hình 2D.
- "hashtags": 4-5 hashtag tiếng Việt không dấu.`;

        const trySearchPayload = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.92, topP: 0.95 },
            tools: [{ googleSearch: {} }]
        };

        return dedupedCall(dedupKey, async () => {
            const hasKey = Boolean(getApiKey());

            // Path 1: Only invoke Gemini Search Grounding when user explicitly triggers AI refresh (forceRefresh=true),
            // and try at most 1 active model (never loop across 7 models!)
            if (hasKey && forceRefresh) {
                const discovered = caches.modelsByKey.get(hashString(getApiKey())) || [];
                const searchModel = lastActiveTextModel || discovered.find((m) => /gemini/i.test(m)) || MODELS.TEXT;
                try {
                    const res = await fetchGeminiWithRetry(searchModel, trySearchPayload, { signal, timeoutMs: 18000 });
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

                        const normalized = parsed.slice(0, 5).map((item, idx) => ({
                            id: `trend-${todayIso}-${niche}-${idx}`,
                            dateDisplay: todayDisplay,
                            title: String(item.title || '').trim(),
                            category: String(item.category || 'lifehack').trim(),
                            factSummary: String(item.factSummary || '').trim(),
                            sourceNote: String(item.sourceNote || 'Tổng hợp báo chí chính thống').trim(),
                            hook: String(item.hook || '').trim(),
                            scenes: Array.isArray(item.scenes) ? item.scenes.map((s) => String(s || '').trim()).filter(Boolean) : [],
                            hashtags: String(item.hashtags || '#tinnong #reelsvn #xuhuong').trim(),
                            sources: webSources.slice(0, 4),
                            grounded: webSources.length > 0,
                            sourceType: 'gemini-search'
                        })).filter((x) => x.title && x.scenes.length >= 2);

                        if (normalized.length > 0) {
                            recordCreativeItems(normalized.map((x) => x.title));
                            return { dateDisplay: todayDisplay, items: normalized, grounded: webSources.length > 0, sourceType: 'gemini-search' };
                        }
                    }
                } catch (err) {
                    if (err.name === 'AbortError' || err.code === 'INVALID_API_KEY') throw err;
                    console.warn(`Daily trends grounding on ${searchModel} fallback to public RSS:`, err.message);
                }
            }

            // Path 2: Fetch live Public RSS Feeds; if API Key is set, let AI adapt them into genuine 6-scene stories
            const rssItems = await fetchPublicRssTrends({ niche, signal });
            if (rssItems.length > 0) {
                if (hasKey) {
                    try {
                        const rssDigest = rssItems
                            .slice(0, 4)
                            .map((r, i) => `${i + 1}. Tiêu đề: "${r.rawTitle}" | Nguồn: ${r.publisher} | Tóm tắt: "${r.desc}"`)
                            .join('\n');
                        const formatPrompt = `Hôm nay là ${todayDisplay}. Dưới đây là 4 tin tức CÓ THẬT vừa lấy từ báo chí Việt Nam:
${rssDigest}

${CREATOR_ETHICS_AND_POLICY_RULE}
Hãy chuyển thể CHÍNH XÁC 4 tin trên thành 4 kịch bản Reels ngắn trung thực (KHÔNG bịa thêm số liệu ngoài bản tin) dạng mảng JSON gồm:
- "title", "category" (1 trong [office, career, finance, humor, lifehack, warning, reminder, music, vlog, bts]), "factSummary", "sourceNote", "hook", "scenes" (mảng 6 câu thoại ngắn 8-16 từ), "hashtags".`;

                        const textPayload = {
                            contents: [{ parts: [{ text: formatPrompt }] }],
                            generationConfig: { temperature: 0.92, topP: 0.95, responseMimeType: 'application/json' }
                        };
                        const aiRes = await fetchTextWithFallback(textPayload, { signal, maxAttempts: 2 });
                        const aiRaw = aiRes?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                        const aiParsed = safeExtractJsonFromText(aiRaw);
                        if (Array.isArray(aiParsed) && aiParsed.length > 0) {
                            const formattedItems = aiParsed.slice(0, 4).map((item, idx) => {
                                const srcItem = rssItems[idx] || rssItems[0];
                                return {
                                    id: `trend-rss-ai-${todayIso}-${niche}-${idx}`,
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
                                    sourceType: 'rss-gemini-free'
                                };
                            });
                            recordCreativeItems(formattedItems.map((x) => x.title));
                            return { dateDisplay: todayDisplay, items: formattedItems, grounded: true, sourceType: 'rss-gemini-free' };
                        }
                    } catch (aiErr) {
                        if (aiErr.name === 'AbortError') throw aiErr;
                        console.warn('RSS + Gemini Free format fallback to raw RSS cards:', aiErr.message);
                    }
                }

                const rawItems = buildRawRssTrendCards(rssItems, niche, todayIso, todayDisplay);
                return { dateDisplay: todayDisplay, items: rawItems, grounded: true, sourceType: 'rss-free' };
            }

            throw new ApiError('SERVER_ERROR', 'Không thể kết nối nguồn tin nóng hoặc Google Search lúc này. Vui lòng thử lại sau.');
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

        const res = await fetchTextWithFallback(payload, { signal });
        const raw = res?.candidates?.[0]?.content?.parts?.[0]?.text;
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

    function clearMediaCaches() {
        caches.prompts.clear();
        caches.ttsPcm.clear();
        caches.images.clear();
        try {
            global.sessionStorage?.removeItem(RECENT_HISTORY_KEY);
        } catch (_) {}
    }

    App.geminiApi = {
        ApiError,
        testApiKey,
        discoverAvailableTextModels,
        dumpFreshScripts,
        dumpTopicToStudioContent,
        enhanceStorytelling,
        generateConnectedSeries,
        generateNextSeriesEpisode,
        generateRealisticVisualPrompts,
        generateRealSceneSearchQueries,
        generateCartoonVisualPrompts,
        generateGoogleFlowPrompts,
        dumpContentTo2DScenes,
        fetchDailyTrendsAndNews,
        quickLocalPolicyScan,
        auditScriptPolicyAndFacts,
        generateCustomSceneSvgs,
        generateCustomPropSvgs,
        generateLayeredAiScenes,
        generateMultiBeatStoryboard,
        generateSocialCaption,
        fetchSceneTtsPcm,
        fetchCombinedTtsPcm,
        fetchCombinedTtsChunks,
        fetchBatchLiveTtsPcm,
        fetchSceneImageDataUrl,
        clearMediaCaches
    };
})(window);

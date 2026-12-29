/* ==========================================================================
   Shared Pure Utilities
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});

    const HTML_ESCAPE_MAP = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    };

    function sanitizeHttpUrl(rawUrl, fallback = '') {
        const trimmed = String(rawUrl || '').trim();
        if (!trimmed) return fallback;
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return fallback;
            }
            return parsed.href.replace(/\/+$/, '');
        } catch (_) {
            return fallback;
        }
    }

    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
    }

    function debounce(fn, wait = 200) {
        let timer = null;
        return function (...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), wait);
        };
    }

    function hashString(str) {
        let hash = 2166136261;
        const input = String(str || '');
        for (let i = 0; i < input.length; i++) {
            hash ^= input.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(36);
    }

    const safeStorage = {
        get(key, fallback) {
            try {
                const raw = global.localStorage.getItem(key);
                if (raw === null) return fallback;
                return JSON.parse(raw);
            } catch (e) {
                return fallback;
            }
        },
        set(key, value) {
            try {
                global.localStorage.setItem(key, JSON.stringify(value));
                return true;
            } catch (e) {
                return false;
            }
        },
        getRaw(key, fallback = '') {
            try {
                const raw = global.localStorage.getItem(key);
                return raw === null ? fallback : raw;
            } catch (e) {
                return fallback;
            }
        },
        setRaw(key, value) {
            try {
                global.localStorage.setItem(key, String(value));
                return true;
            } catch (e) {
                return false;
            }
        }
    };

    function formatCompactNumber(n) {
        const num = Number(n) || 0;
        if (num >= 1000000) return (num / 1000000).toFixed(2).replace(/\.00$/, '') + 'M';
        if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
        return String(num);
    }

    function formatTimeMMSS(seconds) {
        const total = Math.max(0, Math.floor(seconds || 0));
        const mins = Math.floor(total / 60);
        const secs = total % 60;
        return `${mins < 10 ? '0' + mins : mins}:${secs < 10 ? '0' + secs : secs}`;
    }

    function formatDateTimeVN(iso) {
        if (!iso) return 'Chưa đặt giờ';
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return 'Chưa đặt giờ';
        return d.toLocaleString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            day: '2-digit',
            month: '2-digit'
        });
    }

    function getDefaultTomorrowSchedule(hour = 20, minute = 0, daysAhead = 1) {
        const target = new Date(Date.now() + daysAhead * 86400000);
        target.setHours(hour, minute, 0, 0);
        return new Date(target.getTime() - target.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
    }

    function addDaysToSchedule(scheduleIso, daysToAdd) {
        const base = scheduleIso ? new Date(scheduleIso) : new Date(Date.now() + 86400000);
        const safe = Number.isNaN(base.getTime()) ? new Date(Date.now() + 86400000) : base;
        const shifted = new Date(safe.getTime() + daysToAdd * 86400000);
        return new Date(shifted.getTime() - shifted.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
    }

    function toLocalDateTimeInput(d) {
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }

    function buildWeeklyScheduleSlots(startIso, count, { slots = ['11:30', '20:00'], restDay = 0 } = {}) {
        const total = Math.max(0, parseInt(count, 10) || 0);
        if (total === 0) return [];
        const base = startIso ? new Date(startIso) : new Date(Date.now() + 86400000);
        const cursorDay = Number.isNaN(base.getTime()) ? new Date(Date.now() + 86400000) : new Date(base.getTime());
        cursorDay.setHours(0, 0, 0, 0);

        const cleanSlots = Array.isArray(slots) && slots.length > 0 ? slots : ['11:30', '20:00'];
        const results = [];
        let guard = 0;

        while (results.length < total && guard < 365) {
            guard++;
            if (restDay >= 0 && cursorDay.getDay() === restDay) {
                cursorDay.setDate(cursorDay.getDate() + 1);
                continue;
            }
            for (const hhmm of cleanSlots) {
                if (results.length >= total) break;
                const [hh, mm] = String(hhmm).split(':').map((n) => parseInt(n, 10) || 0);
                const slotDate = new Date(cursorDay.getTime());
                slotDate.setHours(hh, mm, 0, 0);
                if (slotDate.getTime() >= (Number.isNaN(base.getTime()) ? Date.now() : base.getTime() - 60000)) {
                    results.push(toLocalDateTimeInput(slotDate));
                }
            }
            cursorDay.setDate(cursorDay.getDate() + 1);
        }
        return results;
    }

    async function copyToClipboard(text) {
        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (e) {
                // Fall back to execCommand below
            }
        }
        const tempInput = document.createElement('textarea');
        tempInput.value = text;
        tempInput.setAttribute('readonly', '');
        tempInput.style.position = 'fixed';
        tempInput.style.opacity = '0';
        document.body.appendChild(tempInput);
        tempInput.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch (e) {
            ok = false;
        }
        document.body.removeChild(tempInput);
        return ok;
    }

    function cleanNarrationText(raw) {
        if (!raw) return '';
        return String(raw)
            .replace(/^[•\-\*]\s*/g, '')
            .replace(/^(\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}|\d+\s*[-–]\s*\d+\s*s)\s*:\s*/i, '')
            .replace(/^(Phần|Cảnh)\s*\d+\s*:\s*/i, '')
            .trim();
    }

    function splitScriptIntoFiveScenes(hook, body, cta) {
        const rawLines = (body || '')
            .split('\n')
            .map((l) => cleanNarrationText(l))
            .filter(Boolean);

        const cleanHook = cleanNarrationText(hook);
        const cleanCta = cleanNarrationText(cta);
        const midLines = [];
        rawLines.forEach((line) => {
            if (rawLines.length >= 3) {
                midLines.push(line);
            } else {
                const sentences = line.replace(/([.!?])\s+/g, '$1\n').split('\n').map((s) => s.trim()).filter(Boolean);
                midLines.push(...(sentences.length > 0 ? sentences : [line]));
            }
        });

        return [cleanHook, ...midLines, cleanCta].filter(Boolean);
    }

    function splitScriptIntoScenes(hook, body, cta) {
        const rawLines = (body || '')
            .split('\n')
            .map((l) => cleanNarrationText(l))
            .filter(Boolean);

        const cleanHook = cleanNarrationText(hook);
        const cleanCta = cleanNarrationText(cta);

        if (rawLines.length >= 4) {
            return [cleanHook, ...rawLines, cleanCta].filter(Boolean);
        }
        return splitScriptIntoFiveScenes(hook, body, cta);
    }

    function splitTextIntoVisualBeats(text, maxBeats = 3) {
        const cleaned = cleanNarrationText(text);
        if (!cleaned) return [];

        // Split on natural Vietnamese pauses first
        let parts = cleaned
            .replace(/([,.;:!?—–])\s+|\s+[—–-]\s+/g, '$1\n')
            .split('\n')
            .map((p) => p.trim())
            .filter(Boolean);

        // Merge tiny fragments (< 4 words) so cuts don't flash for < 1s
        const merged = [];
        for (const part of parts) {
            const wc = part.split(/\s+/).filter(Boolean).length;
            if (merged.length > 0 && wc < 4) {
                merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`.trim();
            } else {
                merged.push(part);
            }
        }
        parts = merged.length > 0 ? merged : [cleaned];

        // Subdivide long clauses (> 11 words) cleanly into ~6-8 word beats
        const expanded = [];
        for (const part of parts) {
            const words = part.split(/\s+/).filter(Boolean);
            if (words.length <= 11) {
                expanded.push(part);
            } else {
                const subCount = Math.min(maxBeats, Math.ceil(words.length / 7));
                const chunkLen = Math.ceil(words.length / subCount);
                for (let s = 0; s < words.length; s += chunkLen) {
                    const slice = words.slice(s, s + chunkLen).join(' ');
                    if (slice) expanded.push(slice);
                }
            }
        }

        // Clamp total beats to maxBeats by balancing tail fragments
        if (expanded.length <= maxBeats) return expanded;
        const result = expanded.slice(0, maxBeats - 1);
        result.push(expanded.slice(maxBeats - 1).join(' '));
        return result;
    }

    function base64ToArrayBuffer(base64) {
        const binaryString = atob(base64);
        const len = binaryString.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }
        return bytes.buffer;
    }

    function sleep(ms, signal) {
        return new Promise((resolve, reject) => {
            if (signal && signal.aborted) {
                reject(new DOMException('Aborted', 'AbortError'));
                return;
            }
            const id = setTimeout(() => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve();
            }, ms);
            function onAbort() {
                clearTimeout(id);
                reject(new DOMException('Aborted', 'AbortError'));
            }
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
        });
    }

    function alignWordTimingsToWords(words, wordTimings, sceneDur, rate = 1) {
        const list = Array.isArray(words) ? words : [];
        const safeDur = Math.max(0.2, Number(sceneDur) || 2.5);
        const safeRate = Math.max(0.5, Number(rate) || 1.0);
        if (list.length === 0) return [];
        if (!Array.isArray(wordTimings) || wordTimings.length === 0) return null;

        const norm = (s) =>
            String(s || '')
                .toLowerCase()
                .replace(/[^\p{L}\p{N}]+/gu, '')
                .trim();

        const timings = wordTimings
            .map((t) => ({
                norm: norm(t?.text),
                start: Math.max(0, Math.min(safeDur, (Number(t?.startSec) || 0) / safeRate)),
                end: Math.max(0, Math.min(safeDur, (Number(t?.endSec) || 0) / safeRate))
            }))
            .filter((t) => t.end >= t.start);

        if (timings.length === 0) return null;

        const aligned = new Array(list.length).fill(null);
        let wtIdx = 0;
        for (let i = 0; i < list.length && wtIdx < timings.length; i++) {
            const wNorm = norm(list[i]);
            if (!wNorm) continue;
            let matchedAt = -1;
            const limit = Math.min(timings.length, wtIdx + 4);
            for (let j = wtIdx; j < limit; j++) {
                if (timings[j].norm === wNorm || (wNorm.length >= 2 && timings[j].norm && (timings[j].norm.includes(wNorm) || wNorm.includes(timings[j].norm)))) {
                    matchedAt = j;
                    break;
                }
            }
            if (matchedAt >= 0) {
                aligned[i] = { startSec: timings[matchedAt].start, endSec: Math.max(timings[matchedAt].start + 0.05, timings[matchedAt].end) };
                wtIdx = matchedAt + 1;
            }
        }

        // Fill any gaps smoothly by interpolating between matched neighbors
        let matchedCount = aligned.filter(Boolean).length;
        if (matchedCount === 0) return null;

        for (let i = 0; i < aligned.length; i++) {
            if (aligned[i]) continue;
            let prevIdx = i - 1;
            while (prevIdx >= 0 && !aligned[prevIdx]) prevIdx--;
            let nextIdx = i + 1;
            while (nextIdx < aligned.length && !aligned[nextIdx]) nextIdx++;

            const t0 = prevIdx >= 0 ? aligned[prevIdx].endSec : 0;
            const t1 = nextIdx < aligned.length ? aligned[nextIdx].startSec : Math.min(safeDur, timings[timings.length - 1].end);
            const spanCount = (nextIdx < aligned.length ? nextIdx : aligned.length) - (prevIdx >= 0 ? prevIdx + 1 : 0);
            const slotIdx = i - (prevIdx >= 0 ? prevIdx + 1 : 0);
            const step = Math.max(0.04, (t1 - t0) / Math.max(1, spanCount));
            const s = Math.min(safeDur - 0.04, t0 + slotIdx * step);
            aligned[i] = { startSec: s, endSec: Math.min(safeDur, s + step) };
        }
        return aligned;
    }

    App.utils = {
        escapeHtml,
        sanitizeHttpUrl,
        debounce,
        hashString,
        safeStorage,
        formatCompactNumber,
        formatTimeMMSS,
        formatDateTimeVN,
        getDefaultTomorrowSchedule,
        addDaysToSchedule,
        buildWeeklyScheduleSlots,
        copyToClipboard,
        cleanNarrationText,
        splitScriptIntoFiveScenes,
        splitScriptIntoScenes,
        splitTextIntoVisualBeats,
        alignWordTimingsToWords,
        base64ToArrayBuffer,
        sleep
    };
})(window);

/* ==========================================================================
   Unified 6-Step Studio Workspace — Chuyện Gì Cũng Kể
   - Flows strictly along the 6-step channel workflow:
     1. Ý Tưởng & Định Dạng (Reels / Story / Video Dài / Post Image / Post Image+Text / Post Text)
     2. Kịch Bản & Thời Lượng Chuẩn Nền Tảng (Keyed DOM + 250ms debounce, 0 re-render)
     3. Hình Ảnh / Google Flow / Hoạt Hình 2D / 3D VRM
     4. Giọng Đọc AI Đa Nhân Vật (Gemini TTS / Live / ElevenLabs + IDB Cache)
     5. Dựng Timeline & Xuất Full HD (.MP4 / .PNG / .SRT / CapCut .ZIP)
     6. Tối Ưu Đa Kênh & Lên Lịch 2×6
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { SCENE_META, MOTION_TYPES, CONTENT_FORMATS } = App.CONFIG;
    const {
        escapeHtml,
        debounce,
        hashString,
        formatTimeMMSS,
        splitTextIntoVisualBeats,
        copyToClipboard,
        getDefaultTomorrowSchedule,
        buildWeeklyScheduleSlots
    } = App.utils;

    const MAX_SCENES = 40;
    let currentStep = 1;
    let currentFormat = 'reels';
    let currentPillar = 'Hài hước';
    let currentAspectRatio = '9:16';
    let currentTitle = '';
    let currentHeadline = '';
    let currentSubheadline = '';
    let currentBadgeText = '';
    let currentPostText = '';
    let currentHashtags = '';
    let currentPostBgImg = null;
    let currentPostBgUrl = '';
    let currentExportBlob = null;
    let currentExportFilename = 'video-ai.mp4';
    let currentHooks = [];
    let currentSlides = [];
    let currentSlideIdx = 0;
    let currentThumbnailHeadline = '';
    let currentThumbnailPrompt = '';
    let currentProjectId = `proj_${Date.now().toString(36)}`;
    const DRAFT_STORAGE_KEY = 'reels_studio_active_draft_v1';

    // Strictly AI-generated or user-entered scenes (no prefilled mock scripts)
    let sceneRows = [];

    // Uploaded media slots indexed by scene index
    let flowSlots = [];
    let abortCtrl = null;
    let promptAbortCtrl = null;
    let initialized = false;
    let scrubberSeeking = false;

    function ensureProjectId() {
        if (!currentProjectId) currentProjectId = `proj_${Date.now().toString(36)}`;
        return currentProjectId;
    }

    function draftAssetKey(projId, kind, idx) {
        return `draft_${kind}:${projId}:${idx}`;
    }

    async function saveSlotAssetToIdb(kind, idx, fileOrBlob, meta = {}) {
        if (!fileOrBlob || !App.idbCache?.set) return;
        const projId = ensureProjectId();
        try {
            const buffer = fileOrBlob instanceof ArrayBuffer
                ? fileOrBlob
                : typeof fileOrBlob.arrayBuffer === 'function'
                    ? await fileOrBlob.arrayBuffer()
                    : null;
            if (!buffer || buffer.byteLength === 0) return;
            await App.idbCache.set(draftAssetKey(projId, kind, idx), {
                buffer,
                mimeType: meta.mimeType || fileOrBlob.type || (kind === 'audio' ? 'audio/wav' : 'video/mp4'),
                name: meta.name || fileOrBlob.name || `${kind}-${idx + 1}`,
                isVideo: Boolean(meta.isVideo)
            });
        } catch (err) {
            console.debug('Skip IDB slot save:', err?.message || err);
        }
    }

    function removeSlotAssetFromIdb(kind, idx) {
        const projId = ensureProjectId();
        App.idbCache?.set?.(draftAssetKey(projId, kind, idx), { deleted: true }).catch(() => {});
    }

    function persistActiveDraft() {
        try {
            const payload = {
                id: ensureProjectId(),
                title: currentTitle,
                headline: currentHeadline,
                subheadline: currentSubheadline,
                badgeText: currentBadgeText,
                postText: currentPostText,
                hashtags: currentHashtags,
                format: currentFormat,
                aspectRatio: currentAspectRatio,
                visualStyle: document.getElementById('st-visual-style')?.value || '',
                ttsEngine: document.getElementById('st-tts-engine')?.value || 'vi-local',
                scenes: sceneRows.map((r) => ({
                    text: String(r?.text || ''),
                    voiceRole: r?.voiceRole || 'narrator',
                    keyframePrompt: String(r?.keyframePrompt || ''),
                    visualPrompt: String(r?.visualPrompt || ''),
                    duration: Number(r?.duration) || 5.0
                })),
                updatedAt: Date.now()
            };
            App.utils?.safeStorage?.set?.(DRAFT_STORAGE_KEY, payload);
        } catch (_) {}
    }

    const debouncedPersistDraft = debounce(persistActiveDraft, 400);

    function revokeSlotMediaUrl(slot) {
        if (slot?.url && String(slot.url).startsWith('blob:')) {
            try {
                URL.revokeObjectURL(slot.url);
            } catch (_) {}
        }
    }

    function clearAllFlowSlots() {
        flowSlots.forEach(revokeSlotMediaUrl);
        flowSlots = [];
    }

    function setCurrentPostBg(imgObj, blobUrl = '') {
        if (currentPostBgUrl && currentPostBgUrl !== blobUrl && String(currentPostBgUrl).startsWith('blob:')) {
            try {
                URL.revokeObjectURL(currentPostBgUrl);
            } catch (_) {}
        }
        currentPostBgImg = imgObj || null;
        currentPostBgUrl = blobUrl || '';
    }

    function getFormatMeta(fmtId = currentFormat) {
        return CONTENT_FORMATS[fmtId] || CONTENT_FORMATS.reels;
    }

    function isVideoFormat(fmtId = currentFormat) {
        const k = getFormatMeta(fmtId).kind;
        return k === 'video';
    }

    function isCarouselFormat(fmtId = currentFormat) {
        return getFormatMeta(fmtId).kind === 'carousel';
    }

    function isPostImageFormat(fmtId = currentFormat) {
        const k = getFormatMeta(fmtId).kind;
        return k === 'image' || k === 'image-text';
    }

    function isTextOnlyFormat(fmtId = currentFormat) {
        return getFormatMeta(fmtId).kind === 'text';
    }

    function computeEstimatedDuration() {
        const speed = parseFloat(document.getElementById('st-speed')?.value || '1.0') || 1.0;
        const totalWords = sceneRows.reduce(
            (sum, r) => sum + String(r.text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim().split(/\s+/).filter(Boolean).length,
            0
        );
        const wps = (getFormatMeta().wordsPerSec || 2.6) * speed;
        const sec = Math.max(sceneRows.length * 2.2, Math.round(totalWords / Math.max(1.2, wps)));
        return { sec, totalWords };
    }

    function getEffectiveDurationSpec() {
        const fmt = getFormatMeta();
        const rawTarget = document.getElementById('st-target-duration')?.value || 'auto';
        const customSec = parseInt(rawTarget, 10);
        if (Number.isFinite(customSec) && customSec > 0) {
            const secPerScene = customSec <= 60 ? 6 : customSec <= 180 ? 10 : customSec <= 360 ? 14 : 17;
            return {
                recommendedSec: customSec,
                minSec: Math.max(5, Math.round(customSec * 0.72)),
                maxSec: Math.round(customSec * 1.35),
                sceneCount: Math.max(3, Math.min(36, Math.round(customSec / secPerScene)))
            };
        }
        return {
            recommendedSec: fmt.recommendedSec || 45,
            minSec: fmt.minSec || 15,
            maxSec: fmt.maxSec || 60,
            sceneCount: fmt.defaultScenes || 7
        };
    }

    function updateDurationMeterUI() {
        const meterEl = document.getElementById('st-duration-meter');
        const sceneCountEl = document.getElementById('st-scene-count-label');
        if (sceneCountEl) {
            sceneCountEl.textContent = `${sceneRows.length} cảnh`;
        }
        if (!meterEl) return;
        const fmt = getFormatMeta();
        if (!isVideoFormat()) {
            const wc = String(currentPostText || '').trim().split(/\s+/).filter(Boolean).length;
            meterEl.className = 'max-w-full px-2.5 py-1 rounded-xl sm:rounded-full text-[11px] font-mono font-bold bg-[#fff8dc] text-[#1c1917] border border-[#1c1917]/20 break-words';
            meterEl.textContent = `${fmt.badge} · ${wc} chữ bài đăng`;
            return;
        }
        const durSpec = getEffectiveDurationSpec();
        const { sec, totalWords } = computeEstimatedDuration();
        const inRange = sec >= durSpec.minSec && sec <= durSpec.maxSec;
        if (inRange) {
            meterEl.className = 'max-w-full px-2.5 py-1 rounded-xl sm:rounded-full text-[11px] font-mono font-bold bg-[#dcfce7] text-[#15803d] border border-emerald-300 break-words';
            meterEl.textContent = `✓ ~${sec}s (${totalWords} từ) • Mục tiêu ${durSpec.minSec}–${durSpec.maxSec}s`;
        } else if (sec < durSpec.minSec) {
            meterEl.className = 'max-w-full px-2.5 py-1 rounded-xl sm:rounded-full text-[11px] font-mono font-bold bg-[#fef3c7] text-[#b45309] border border-amber-300 break-words';
            meterEl.textContent = `⚠ ~${sec}s (${totalWords} từ) • Hơi ngắn (nên ${durSpec.minSec}–${durSpec.maxSec}s)`;
        } else {
            meterEl.className = 'max-w-full px-2.5 py-1 rounded-xl sm:rounded-full text-[11px] font-mono font-bold bg-[#fee2e2] text-[#b91c1c] border border-rose-300 break-words';
            meterEl.textContent = `⚠ ~${sec}s (${totalWords} từ) • Vượt ${durSpec.maxSec}s (chọn thời lượng lớn hơn ở Mục 1)`;
        }
    }

    function setStep(stepNum, { scroll = true } = {}) {
        const raw = Number(stepNum) || 1;
        const clamped = Math.max(1, Math.min(4, raw));
        currentStep = clamped;
        const isTxt = isTextOnlyFormat();
        document.querySelectorAll('[data-studio-step-btn]').forEach((btn) => {
            const s = Number(btn.dataset.studioStepBtn);
            const active = s === clamped;
            const isDimmed = s === 3 && isTxt;
            btn.className = active
                ? `min-h-9 py-1.5 px-2 sm:px-3 rounded-xl bg-[#facc15] text-[#1c1917] border-2 border-[#fffdf8] shadow-[2px_2px_0_#ea580c] text-[11px] sm:text-xs font-black inline-flex items-center justify-center gap-1 text-center leading-tight min-w-0 cursor-pointer transition ${isDimmed ? 'opacity-50' : ''}`
                : `min-h-9 py-1.5 px-2 sm:px-3 rounded-xl bg-[#292524] text-[#f5e6d3] border border-[#facc15]/30 hover:border-[#facc15] hover:text-[#facc15] text-[11px] sm:text-xs font-bold inline-flex items-center justify-center gap-1 text-center leading-tight min-w-0 cursor-pointer transition ${isDimmed ? 'opacity-45' : ''}`;
        });

        let targetPane = null;
        document.querySelectorAll('[data-studio-pane]').forEach((pane) => {
            const pNum = Number(pane.dataset.studioPane);
            const isActive = pNum === clamped;
            pane.classList.toggle('ring-2', isActive && scroll);
            pane.classList.toggle('ring-[#facc15]', isActive && scroll);
            if (isActive) targetPane = pane;
        });

        if (clamped === 3) renderVisualMediaSlots();
        if (clamped === 4) {
            const capDetails = document.getElementById('st-caption-details');
            if (capDetails) capDetails.open = true;
        }
        if (scroll && targetPane && typeof targetPane.scrollIntoView === 'function') {
            targetPane.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    function applyAspectRatioAndStage(ratioKey, { redraw = true } = {}) {
        const spec = App.mediaEngine.setAspectRatio?.(ratioKey) || { key: ratioKey || '9:16', w: 540, h: 960, label: '9:16' };
        currentAspectRatio = spec.key;

        const ratioSel = document.getElementById('st-aspect-ratio');
        if (ratioSel && ratioSel.value !== spec.key) ratioSel.value = spec.key;

        const frame = document.getElementById('st-stage-frame');
        if (frame) {
            const base = 'relative w-full bg-[#1c1917] p-2 shadow-2xl border-4 border-[#1c1917] dark:border-white/15 transition-all duration-300 mx-auto';
            if (spec.key === '16:9') {
                frame.className = `${base} max-w-[460px] aspect-video rounded-[18px]`;
            } else if (spec.key === '1:1') {
                frame.className = `${base} max-w-[300px] aspect-square rounded-[22px]`;
            } else if (spec.key === '4:5') {
                frame.className = `${base} max-w-[270px] aspect-[4/5] rounded-[24px]`;
            } else {
                frame.className = `${base} max-w-[250px] sm:max-w-[275px] aspect-[9/16] rounded-[28px]`;
            }
        }

        const stageBadge = document.getElementById('st-stage-ratio-badge');
        const q = document.getElementById('st-export-quality')?.value || '1080p';
        const preset = App.mediaEngine.getExportPreset?.(q, spec.key);
        if (stageBadge && preset) {
            stageBadge.textContent = `${spec.key} • ${preset.width}×${preset.height}`;
        }

        if (redraw) redrawStagePreview();
        return spec;
    }

    function redrawStagePreview() {
        if (isCarouselFormat()) {
            const slide = currentSlides[currentSlideIdx] || {
                headline: currentHeadline || currentTitle,
                subheadline: currentSubheadline,
                body: currentPostText
            };
            const ind = document.getElementById('st-slide-indicator');
            if (ind) ind.textContent = `Slide ${currentSlideIdx + 1} / ${Math.max(1, currentSlides.length)}`;
            App.mediaEngine.renderPostImageCard?.({
                headline: slide.headline || currentTitle,
                subheadline: slide.subheadline || '',
                bodyText: slide.body || '',
                badgeText: currentBadgeText || currentPillar,
                slideLabel: currentSlides.length > 0 ? `${currentSlideIdx + 1}/${currentSlides.length}` : '',
                bgImageObj: slide.bgImg || currentPostBgImg,
                ratioKey: currentAspectRatio,
                showMascot: false
            });
            return;
        }
        if (isPostImageFormat() || isTextOnlyFormat()) {
            App.mediaEngine.renderPostImageCard?.({
                headline: currentHeadline || currentTitle,
                subheadline: currentSubheadline,
                badgeText: currentBadgeText || currentPillar,
                bgImageObj: currentPostBgImg,
                ratioKey: currentAspectRatio,
                showMascot: true
            });
            return;
        }
        const scenes = App.mediaEngine.getScenes?.() || [];
        if (scenes.length > 0) {
            const st = App.mediaEngine.getPlaybackState();
            App.mediaEngine.renderFrameAtTime(st.currentTime || 0);
        } else {
            App.mediaEngine.drawPlaceholderCanvas(currentTitle || 'Studio Sáng Tạo Đa Nền Tảng');
        }
    }

    function applyContentFormat(fmtId, { syncRatio = true } = {}) {
        const fmt = getFormatMeta(fmtId);
        currentFormat = fmt.id;

        document.querySelectorAll('[data-format-card]').forEach((btn) => {
            const active = btn.dataset.formatCard === fmt.id;
            btn.className = active
                ? 'min-w-0 p-2.5 rounded-2xl text-left border-2 border-[#1c1917] bg-[#facc15] text-[#1c1917] shadow-[3px_3px_0_#1c1917] transition cursor-pointer'
                : 'min-w-0 p-2.5 rounded-2xl text-left border border-[#d6c6ac] dark:border-[#facc15]/25 bg-[#fffdf8] dark:bg-[#241f1a] text-[#1c1917] dark:text-[#fffdf8] hover:border-[#1c1917] dark:hover:border-[#facc15] transition cursor-pointer';
        });

        const isVid = isVideoFormat();
        const isImg = isPostImageFormat();
        const isCar = isCarouselFormat();
        const isTxt = isTextOnlyFormat();

        document.getElementById('st-script-video-wrap')?.classList.toggle('hidden', !isVid);
        document.getElementById('st-script-post-wrap')?.classList.toggle('hidden', isVid);
        document.getElementById('st-card-media-voice')?.classList.toggle('hidden', isTxt);
        document.getElementById('st-post-visual-controls')?.classList.toggle('hidden', !isImg && !isCar);
        document.getElementById('st-carousel-controls')?.classList.toggle('hidden', !isCar);
        document.getElementById('btn-st-gen-carousel-imgs')?.classList.toggle('hidden', !isCar);
        document.getElementById('btn-st-gen-post-img')?.classList.toggle('hidden', isCar);
        document.getElementById('st-video-visual-controls')?.classList.toggle('hidden', !isVid);
        document.getElementById('st-step4-voice-btn')?.classList.toggle('opacity-45', isTxt);
        document.getElementById('st-playback-bar')?.classList.toggle('hidden', !isVid);
        document.getElementById('st-export-video-actions')?.classList.toggle('hidden', !isVid);
        document.getElementById('btn-st-export-thumb')?.classList.toggle('hidden', fmt.id !== 'long-video');
        document.getElementById('st-export-carousel-actions')?.classList.toggle('hidden', !isCar);
        document.getElementById('st-export-image-actions')?.classList.toggle('hidden', !isImg);
        document.getElementById('st-export-text-actions')?.classList.toggle('hidden', !isTxt);

        // Toggle step 2 subheadline/card vs scenes visibility
        document.getElementById('st-card-headline-row')?.classList.toggle('hidden', isTxt && !isImg && !isCar);

        // Update format hint badge in header
        const fmtBadge = document.getElementById('st-active-format-pill');
        if (fmtBadge) {
            fmtBadge.textContent = `${fmt.label} (${fmt.badge})`;
        }

        if (syncRatio) {
            applyAspectRatioAndStage(fmt.defaultRatio, { redraw: true });
        } else {
            redrawStagePreview();
        }
        updateDurationMeterUI();
    }

    // Keyed scene builder: ONLY runs on load/add/remove/AI pack — NEVER on typing!
    function renderSceneRowsDOM() {
        const container = document.getElementById('st-scenes-list');
        if (!container) return;
        if (sceneRows.length === 0) {
            container.innerHTML = `<div class="p-4 text-center rounded-xl border border-dashed border-[#d6c9b2] dark:border-white/20 text-xs text-[#57534e] dark:text-[#d6c6ac]">Chưa có kịch bản. Hãy nhập ý tưởng ở <strong>Mục 1</strong> và bấm <strong>AI Viết Trọn Gói</strong> (hoặc bấm <strong>+ Thêm Cảnh</strong>).</div>`;
            updateDurationMeterUI();
            return;
        }
        const canDelete = sceneRows.length > 0;
        const frag = document.createDocumentFragment();

        sceneRows.forEach((row, idx) => {
            const meta = SCENE_META[idx] || {
                badge: `${idx + 1}. Cảnh ${idx + 1}`,
                cls: 'text-[#1c1917] bg-[#fff8dc] dark:text-[#fde047] dark:bg-[#2a2212]',
                placeholder: 'Lời thoại cảnh tiếp theo...'
            };
            const el = document.createElement('div');
            el.className = 'flex flex-col sm:flex-row sm:items-start gap-2 p-2.5 rounded-xl bg-[#fdf6e9] dark:bg-[#241f1a] border border-[#e7dbc6] dark:border-[#facc15]/20 min-w-0';
            el.dataset.sceneIdx = String(idx);
            el.innerHTML = `
                <div class="flex items-center justify-between sm:contents gap-2">
                    <span class="sm:mt-1 px-2 py-1 rounded-lg text-[10px] font-mono font-extrabold shrink-0 ${meta.cls}">${escapeHtml(meta.badge)}</span>
                    <div class="flex sm:hidden items-center gap-1.5 shrink-0">
                        <select data-scene-role="${idx}" title="Giọng nhân vật cảnh này" class="h-8 px-1.5 rounded-lg border border-[#d6c9b2] dark:border-white/20 bg-white dark:bg-[#12100e] text-[11px] font-bold text-[#1c1917] dark:text-[#fffdf8]">
                            <option value="auto" ${row.voiceRole === 'auto' ? 'selected' : ''}>🎙️ Chung</option>
                            <option value="narrator" ${row.voiceRole === 'narrator' ? 'selected' : ''}>🗣️ Dẫn</option>
                            <option value="cat" ${row.voiceRole === 'cat' ? 'selected' : ''}>🐱 Mèo</option>
                            <option value="male" ${row.voiceRole === 'male' ? 'selected' : ''}>👨 Nam</option>
                            <option value="female" ${row.voiceRole === 'female' ? 'selected' : ''}>👩 Nữ</option>
                        </select>
                        <button type="button" data-remove-scene="${idx}" ${canDelete ? '' : 'disabled'} class="w-8 h-8 rounded-lg text-xs text-[#57534e] dark:text-[#f5e6d3]/75 hover:text-[#dc2626] hover:bg-rose-50 dark:hover:bg-rose-950/50 disabled:opacity-30 cursor-pointer" title="Xóa cảnh"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>
                <textarea rows="2" data-scene-text="${idx}" placeholder="${escapeHtml(meta.placeholder)}" class="w-full sm:flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[#d6c9b2] dark:border-white/20 bg-white dark:bg-[#12100e] text-xs font-medium text-[#1c1917] dark:text-[#fffdf8] focus:outline-none focus:border-[#ea580c] resize-y">${escapeHtml(row.text)}</textarea>
                <div class="hidden sm:flex flex-col gap-1 shrink-0">
                    <select data-scene-role="${idx}" title="Giọng nhân vật cảnh này" class="h-7 px-1.5 rounded-lg border border-[#d6c9b2] dark:border-white/20 bg-white dark:bg-[#12100e] text-[10px] font-bold text-[#1c1917] dark:text-[#fffdf8]">
                        <option value="auto" ${row.voiceRole === 'auto' ? 'selected' : ''}>🎙️ Chung</option>
                        <option value="narrator" ${row.voiceRole === 'narrator' ? 'selected' : ''}>🗣️ Dẫn</option>
                        <option value="cat" ${row.voiceRole === 'cat' ? 'selected' : ''}>🐱 Mèo</option>
                        <option value="male" ${row.voiceRole === 'male' ? 'selected' : ''}>👨 Nam</option>
                        <option value="female" ${row.voiceRole === 'female' ? 'selected' : ''}>👩 Nữ</option>
                    </select>
                    <button type="button" data-remove-scene="${idx}" ${canDelete ? '' : 'disabled'} class="h-6 rounded-lg text-[11px] text-[#57534e] dark:text-[#f5e6d3]/75 hover:text-[#dc2626] hover:bg-rose-50 dark:hover:bg-rose-950/50 disabled:opacity-30 cursor-pointer" title="Xóa cảnh"><i class="fa-solid fa-trash"></i></button>
                </div>
            `;
            frag.appendChild(el);
        });

        container.innerHTML = '';
        container.appendChild(frag);
        updateDurationMeterUI();
    }

    function hasVietnameseText(str) {
        return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(String(str || ''));
    }

    function buildVietnameseKeyframePrompt(row, idx) {
        const rawKf = String(row?.keyframePrompt || '').trim();
        if (rawKf) return rawKf;
        const spokenLine = String(row?.text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
        const ratioLabel = currentAspectRatio === '16:9' ? 'khung hình ngang 16:9' : currentAspectRatio === '4:5' ? 'khung hình dọc 4:5' : currentAspectRatio === '1:1' ? 'khung hình vuông 1:1' : 'khung hình dọc 9:16';
        const bible = document.getElementById('st-brand-bible')?.value.trim() || App.brandKit?.getCharacterBible?.() || '';
        const bibleVi = bible && hasVietnameseText(bible) ? `Nhân vật & ánh sáng đồng nhất: ${bible}. ` : '';
        return `Ảnh chụp chân thực như thật (35mm f/1.8) cảnh đời thường Việt Nam minh họa tình huống: "${spokenLine || currentTitle || `Cảnh ${idx + 1}`}". ${bibleVi}Ánh sáng tự nhiên điện ảnh, ${ratioLabel}, không chữ trên ảnh, không watermark.`;
    }

    function buildVietnameseFlowPrompt(row, idx) {
        const rawVisual = String(row?.visualPrompt || '').trim();
        const spokenLine = String(row?.text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
        const ratioLabel = currentAspectRatio === '16:9' ? 'khung hình ngang 16:9' : currentAspectRatio === '4:5' ? 'khung hình dọc 4:5' : currentAspectRatio === '1:1' ? 'khung hình vuông 1:1' : 'khung hình dọc 9:16';
        if (rawVisual && hasVietnameseText(rawVisual)) {
            return rawVisual;
        }
        const bible = document.getElementById('st-brand-bible')?.value.trim() || App.brandKit?.getCharacterBible?.() || '';
        const visualHint = `Chuyển động tự nhiên từ ảnh keyframe trong bối cảnh đời thực Việt Nam minh họa tình huống: "${spokenLine || currentTitle || `Cảnh ${idx + 1}`}"`;
        const bibleVi = bible && hasVietnameseText(bible) ? `Phong cách đồng nhất: ${bible}. ` : '';
        return `${visualHint}. ${bibleVi}Đẩy máy mượt mà, biểu cảm sống động, chỉ có âm thanh môi trường tự nhiên, KHÔNG lời thoại nói trong clip, quay 1080p ${ratioLabel}, không chữ phụ đề, không watermark.`;
    }

    function renderVisualMediaSlots() {
        const list = document.getElementById('st-visual-slots-list');
        if (!list) {
            updateMediaSyncBadge();
            return;
        }
        const frag = document.createDocumentFragment();
        sceneRows.forEach((row, idx) => {
            const slot = flowSlots[idx] || {};
            const card = document.createElement('div');
            card.className = 'p-2.5 rounded-xl border border-[#e7dbc6] dark:border-[#facc15]/20 bg-[#fffdf8] dark:bg-[#241f1a] space-y-2 min-w-0';
            const mediaStatus = slot.videoEl
                ? '🎬 Đã gắn Clip'
                : slot.imageObj
                    ? '🖼️ Đã gắn Ảnh'
                    : 'Chưa gắn hình';
            const audioStatus = slot.audioBuffer
                ? ` · 🎧 ${slot.audioBuffer.duration.toFixed(1)}s`
                : '';
            card.innerHTML = `
                <div class="flex items-center justify-between gap-2 flex-wrap">
                    <span class="text-[11px] font-mono font-extrabold text-[#1c1917] dark:text-[#facc15]">CẢNH ${idx + 1}</span>
                    <span class="text-[10px] font-bold text-[#57534e] dark:text-[#f5e6d3]/75">${mediaStatus}${audioStatus}</span>
                </div>
                ${row.keyframePrompt ? `<textarea rows="2" data-keyframe-prompt-idx="${idx}" placeholder="Prompt Ảnh Gốc (Nano Banana)..." class="w-full px-2.5 py-1.5 rounded-lg border border-[#facc15]/60 bg-[#fffdf0] dark:bg-[#1a1610] text-[10px] font-mono text-[#1c1917] dark:text-[#fde047] focus:outline-none focus:border-[#ea580c]">${escapeHtml(row.keyframePrompt)}</textarea>` : ''}
                <textarea rows="2" data-flow-prompt-idx="${idx}" placeholder="Prompt Chuyển Động Google Flow (Veo 3.1 Image-to-Video)..." class="w-full px-2.5 py-1.5 rounded-lg border border-[#d6c9b2] dark:border-white/20 bg-[#fdf6e9] dark:bg-[#12100e] text-[11px] font-mono text-[#1c1917] dark:text-[#fffdf8] focus:outline-none focus:border-[#ea580c]">${escapeHtml(row.visualPrompt || '')}</textarea>
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <label class="h-7 px-2.5 rounded-lg bg-[#fff8dc] dark:bg-[#3a2f14] border border-[#facc15] text-[10px] font-bold text-[#1c1917] dark:text-[#fde047] inline-flex items-center gap-1 cursor-pointer">
                            <i class="fa-solid fa-upload"></i><span>Ảnh/Clip</span>
                            <input type="file" accept="image/*,video/*" data-slot-upload="${idx}" class="hidden" />
                        </label>
                        <label class="h-7 px-2.5 rounded-lg bg-[#fdf6e9] dark:bg-[#161310] border border-[#d6c6ac] dark:border-white/20 text-[10px] font-bold text-[#1c1917] dark:text-[#f5e6d3] inline-flex items-center gap-1 cursor-pointer hover:border-[#ea580c]">
                            <i class="fa-solid fa-microphone-lines text-[#ea580c]"></i><span>Giọng .WAV</span>
                            <input type="file" accept="audio/*" data-slot-audio="${idx}" class="hidden" />
                        </label>
                    </div>
                    <div class="flex flex-wrap items-center gap-1">
                        <button type="button" data-slot-copy-keyframe="${idx}" class="h-7 px-2 rounded-lg bg-[#fff8dc] dark:bg-[#3a2f14] text-[#1c1917] dark:text-[#fde047] border border-[#facc15]/70 text-[10px] font-bold hover:brightness-95 cursor-pointer">Copy Ảnh</button>
                        <button type="button" data-slot-copy="${idx}" class="h-7 px-2 rounded-lg bg-[#fdf6e9] dark:bg-[#161310] text-[#1c1917] dark:text-[#f5e6d3] border border-[#d6c6ac] dark:border-white/20 text-[10px] font-bold hover:bg-[#fff8dc] dark:hover:bg-[#28221d] cursor-pointer">Copy Motion</button>
                        ${slot.imageObj || slot.videoEl ? `<button type="button" data-slot-clear="${idx}" class="h-7 px-2 rounded-lg text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer">Gỡ Hình</button>` : ''}
                        ${slot.audioBuffer ? `<button type="button" data-slot-clear-audio="${idx}" class="h-7 px-2 rounded-lg text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer">Gỡ Giọng</button>` : ''}
                    </div>
                </div>
            `;
            frag.appendChild(card);
        });
        list.innerHTML = '';
        list.appendChild(frag);
        updateMediaSyncBadge();
    }

    function updateMediaSyncBadge() {
        const badge = document.getElementById('st-media-sync-badge');
        if (!badge) return;
        const total = sceneRows.length;
        const mediaCount = sceneRows.filter((_, i) => flowSlots[i]?.videoEl || flowSlots[i]?.imageObj).length;
        const audioCount = sceneRows.filter((_, i) => Boolean(flowSlots[i]?.audioBuffer)).length;
        badge.textContent = `${mediaCount}/${total} media · ${audioCount}/${total} giọng riêng`;
    }

    function parseBulkScriptText(rawInput) {
        const raw = String(rawInput || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
        if (!raw) return { empty: true, lines: [] };

        const tryParseJson = (txt) => {
            try {
                return JSON.parse(txt);
            } catch (_) {
                return null;
            }
        };

        // Locate JSON even when ChatGPT wraps it with markdown fences or conversational text
        let jsonCandidate = raw;
        const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenceMatch && fenceMatch[1]) {
            jsonCandidate = fenceMatch[1].trim();
        } else {
            const firstObj = raw.indexOf('{');
            const lastObj = raw.lastIndexOf('}');
            const firstArr = raw.indexOf('[');
            const lastArr = raw.lastIndexOf(']');
            if (firstObj !== -1 && lastObj > firstObj && (firstArr === -1 || firstObj < firstArr)) {
                jsonCandidate = raw.slice(firstObj, lastObj + 1);
            } else if (firstArr !== -1 && lastArr > firstArr) {
                jsonCandidate = raw.slice(firstArr, lastArr + 1);
            }
        }

        let parsed = tryParseJson(jsonCandidate);
        if (!parsed && (jsonCandidate.includes('“') || jsonCandidate.includes('”'))) {
            parsed = tryParseJson(jsonCandidate.replace(/[“”]/g, '"'));
        }

        if (parsed && typeof parsed === 'object') {
            const rawList = Array.isArray(parsed)
                ? parsed
                : Array.isArray(parsed.scenes)
                    ? parsed.scenes
                    : Array.isArray(parsed.script)
                        ? parsed.script
                        : Array.isArray(parsed.lines)
                            ? parsed.lines
                            : Array.isArray(parsed.beats)
                                ? parsed.beats
                                : Array.isArray(parsed.storyboard)
                                    ? parsed.storyboard
                                    : [];

            const inlineVisuals = [];
            const lines = rawList
                .map((x, idx) => {
                    if (typeof x === 'string') return x.trim();
                    if (!x || typeof x !== 'object') return '';
                    const txt = String(
                        x.text ?? x.dialogue ?? x.line ?? x.script ?? x.content ?? x.voiceover ?? x.narration ?? x.speech ?? x.thoai ?? x.caption ?? x.audio ?? ''
                    ).trim();
                    const vp = String(x.visualPrompt ?? x.visual_prompt ?? x.prompt ?? x.imagePrompt ?? '').trim();
                    if (vp) inlineVisuals[idx] = vp;
                    if (!txt) return '';
                    const spk = String(x.role ?? x.speaker ?? x.character ?? x.voice ?? '').trim();
                    return spk && !txt.startsWith('[') ? `[${spk}]: ${txt}` : txt;
                })
                .filter(Boolean);

            const topVisuals = Array.isArray(parsed.visualPrompts)
                ? parsed.visualPrompts.map((p) => String(p || '').trim())
                : Array.isArray(parsed.visual_prompts)
                    ? parsed.visual_prompts.map((p) => String(p || '').trim())
                    : [];
            const visualPrompts = lines.length > 0
                ? lines.map((_, i) => topVisuals[i] || inlineVisuals[i] || '')
                : topVisuals.filter(Boolean);

            const hashtagsRaw = parsed.hashtags;
            const hashtags = Array.isArray(hashtagsRaw)
                ? hashtagsRaw.map((h) => String(h || '').trim()).filter(Boolean).join(' ')
                : typeof hashtagsRaw === 'string'
                    ? hashtagsRaw.trim()
                    : '';

            const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
            const headline = typeof parsed.headline === 'string' ? parsed.headline.trim() : '';
            const subheadline = typeof parsed.subheadline === 'string' ? parsed.subheadline.trim() : '';
            const badgeText = typeof parsed.badgeText === 'string' ? parsed.badgeText.trim() : '';
            const postText = typeof parsed.postText === 'string' ? parsed.postText.trim() : '';

            return {
                empty: false,
                isJson: true,
                title,
                headline,
                subheadline,
                badgeText,
                postText,
                hashtags,
                visualPrompts,
                lines,
                hasStructuredFields: Boolean(title || headline || postText || visualPrompts.length > 0)
            };
        }

        const lines = raw
            .split(/\r?\n+/)
            .map((line) => line.replace(/^\s*(?:\d+[\.\)\-:]\s*|[-*•]\s*|cảnh\s*\d+\s*[:\-–]\s*)/i, '').trim())
            .filter(Boolean);
        return { empty: false, isJson: false, title: '', headline: '', subheadline: '', badgeText: '', postText: '', hashtags: '', visualPrompts: [], lines, hasStructuredFields: false };
    }

    async function loadVisualFileIntoSlot(file, idx, { skipPersist = false } = {}) {
        if (!file || !sceneRows[idx]) return;
        const existing = flowSlots[idx] || {};
        revokeSlotMediaUrl(existing);
        const url = URL.createObjectURL(file);
        const isVid = String(file.type || '').startsWith('video/');
        if (isVid) {
            const vid = document.createElement('video');
            vid.preload = 'auto';
            vid.muted = true;
            vid.playsInline = true;
            vid.src = url;
            await new Promise((res, rej) => {
                let settled = false;
                const done = () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    res();
                };
                const timer = setTimeout(done, 1500);
                vid.onloadeddata = done;
                vid.onloadedmetadata = () => {
                    try {
                        if (vid.readyState < 2) vid.currentTime = 0.02;
                    } catch (_) {}
                };
                vid.onseeked = done;
                vid.onerror = () => {
                    clearTimeout(timer);
                    if (!settled) {
                        settled = true;
                        rej(new Error('Video error'));
                    }
                };
                try {
                    vid.load();
                } catch (_) {}
            });
            flowSlots[idx] = { ...existing, videoEl: vid, imageObj: null, url };
        } else {
            const img = await App.mediaEngine.loadImageFromUrl(url);
            flowSlots[idx] = { ...existing, imageObj: img, videoEl: null, url };
        }
        if (!skipPersist) {
            saveSlotAssetToIdb('media', idx, file, { mimeType: file.type, name: file.name, isVideo: isVid });
            persistActiveDraft();
        }
    }

    async function loadDataUrlIntoSlot(dataUrl, idx, isVideo = false) {
        if (!dataUrl || !sceneRows[idx]) return;
        const existing = flowSlots[idx] || {};
        revokeSlotMediaUrl(existing);
        if (isVideo) {
            const vid = document.createElement('video');
            vid.preload = 'auto';
            vid.muted = true;
            vid.playsInline = true;
            vid.src = dataUrl;
            await new Promise((res, rej) => {
                let settled = false;
                const done = () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    res();
                };
                const timer = setTimeout(done, 2500);
                vid.onloadeddata = done;
                vid.onerror = () => {
                    clearTimeout(timer);
                    if (!settled) {
                        settled = true;
                        rej(new Error('Omni video load error'));
                    }
                };
                try {
                    vid.load();
                } catch (_) {}
            });
            flowSlots[idx] = { ...existing, videoEl: vid, imageObj: null, url: '' };
        } else {
            const img = await App.mediaEngine.loadImageFromUrl(dataUrl);
            flowSlots[idx] = { ...existing, imageObj: img, videoEl: null, url: '' };
        }
        try {
            const blob = await fetch(dataUrl).then((r) => r.blob());
            await saveSlotAssetToIdb('media', idx, blob, { mimeType: blob.type, name: `scene-${idx + 1}`, isVideo });
            persistActiveDraft();
        } catch (_) {}
    }

    async function loadAudioFileIntoSlot(file, idx, audioCtx, { skipPersist = false } = {}) {
        if (!file || !sceneRows[idx]) return;
        const rawBuf = await file.arrayBuffer();
        const buf = await audioCtx.decodeAudioData(rawBuf.slice(0));
        const trimmed = App.mediaEngine?.trimAudioSilence
            ? App.mediaEngine.trimAudioSilence(buf, audioCtx)
            : buf;
        const existing = flowSlots[idx] || {};
        flowSlots[idx] = { ...existing, audioBuffer: trimmed, audioName: file.name };
        if (!skipPersist) {
            saveSlotAssetToIdb('audio', idx, rawBuf, { mimeType: file.type || 'audio/wav', name: file.name });
            persistActiveDraft();
        }
    }

    async function restoreSlotAssetsForProject(projId, count) {
        if (!projId || !count || !App.idbCache?.get) return 0;
        let restored = 0;
        let offlineCtx = null;
        const getDecodeCtx = () => {
            if (offlineCtx) return offlineCtx;
            const OfflineCtor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
            if (OfflineCtor) {
                offlineCtx = new OfflineCtor(1, 44100, 44100);
                return offlineCtx;
            }
            const AudioCtor = window.AudioContext || window.webkitAudioContext;
            if (AudioCtor) {
                offlineCtx = new AudioCtor();
                return offlineCtx;
            }
            return null;
        };

        for (let i = 0; i < count; i++) {
            const mediaRec = await App.idbCache.get(draftAssetKey(projId, 'media', i)).catch(() => null);
            if (mediaRec && !mediaRec.deleted && mediaRec.buffer && sceneRows[i]) {
                try {
                    const file = new File([mediaRec.buffer], mediaRec.name || `scene-${i + 1}`, {
                        type: mediaRec.mimeType || (mediaRec.isVideo ? 'video/mp4' : 'image/png')
                    });
                    await loadVisualFileIntoSlot(file, i, { skipPersist: true });
                    restored++;
                } catch (_) {}
            }
            const audioRec = await App.idbCache.get(draftAssetKey(projId, 'audio', i)).catch(() => null);
            if (audioRec && !audioRec.deleted && audioRec.buffer && sceneRows[i]) {
                try {
                    const ctxD = getDecodeCtx();
                    if (ctxD) {
                        const file = new File([audioRec.buffer], audioRec.name || `voice-${i + 1}.wav`, {
                            type: audioRec.mimeType || 'audio/wav'
                        });
                        await loadAudioFileIntoSlot(file, i, ctxD, { skipPersist: true });
                        restored++;
                    }
                } catch (_) {}
            }
        }
        if (restored > 0) {
            renderVisualMediaSlots();
            redrawStagePreview();
        }
        return restored;
    }

    function renderTimelineSceneChips() {
        const wrap = document.getElementById('st-timeline-chips');
        if (!wrap) return;
        const activeScenes = App.mediaEngine.getScenes?.() || [];
        const src = activeScenes.length > 0 ? activeScenes : sceneRows;
        wrap.innerHTML = src
            .map((sc, i) => {
                const dur = Number(sc.duration) || 3;
                const label = String(sc.text || '').replace(/^\[[^\]]+\]\s*:\s*/, '').slice(0, 24);
                return `<button type="button" data-seek-scene="${i}" class="shrink-0 px-2.5 py-1.5 rounded-xl border border-[#d6c6ac] dark:border-[#facc15]/25 bg-[#fdf6e9] dark:bg-[#241f1a] hover:border-[#facc15] text-left cursor-pointer transition">
                    <div class="text-[10px] font-mono font-extrabold text-[#ea580c] dark:text-[#fb923c]">#${i + 1} · ${dur.toFixed(1)}s</div>
                    <div class="text-[11px] font-semibold text-[#1c1917] dark:text-[#fffdf8] truncate max-w-[130px]">${escapeHtml(label || 'Cảnh ' + (i + 1))}</div>
                </button>`;
            })
            .join('');
    }

    function setStudioProgress(pct, text, kind = 'loading') {
        const box = document.getElementById('st-progress-box');
        const bar = document.getElementById('st-progress-bar');
        const label = document.getElementById('st-progress-label');
        const pctEl = document.getElementById('st-progress-pct');
        if (!box || !bar || !label) return;
        box.classList.remove('hidden');
        bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
        const ico = kind === 'done'
            ? '<i class="fa-solid fa-circle-check text-emerald-600 mr-1"></i>'
            : kind === 'error'
                ? '<i class="fa-solid fa-triangle-exclamation text-rose-600 mr-1"></i>'
                : '<i class="fa-solid fa-spinner fa-spin mr-1 text-[#ea580c]"></i>';
        label.innerHTML = `${ico}<span>${escapeHtml(text)}</span>`;
    }

    function renderPersonaSelector() {
        const sel = document.getElementById('st-persona-select');
        const profiles = App.brandKit?.getAllProfiles?.() || [];
        const active = App.brandKit?.getActiveProfile?.();
        if (!sel || profiles.length === 0) return;
        sel.innerHTML = profiles
            .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === active?.id ? 'selected' : ''}>🎭 ${escapeHtml(p.channelName)}</option>`)
            .join('');
    }

    let activeTopicDomainId = '';

    function renderLifeTopicChips() {
        const wrap = document.getElementById('st-topic-chips');
        const domains = App.CONFIG?.LIFE_TOPIC_DOMAINS || [];
        if (!wrap || domains.length === 0) return;
        wrap.innerHTML = domains
            .map((d) => {
                const isAct = d.id === activeTopicDomainId;
                const cls = isAct
                    ? 'h-8 px-3 rounded-full border-2 border-[#181412] bg-gradient-to-r from-[#facc15] to-[#fbbf24] text-[#181412] shadow-[2px_2px_0_#181412] text-[11px] font-black cursor-pointer transition'
                    : 'h-8 px-2.5 rounded-full border border-[#d6c6ac] dark:border-white/20 bg-[#fffaf0] dark:bg-[#241f1a] hover:border-[#ff5a1f] text-[11px] font-bold text-[#181412] dark:text-[#f5e6d3] cursor-pointer transition';
                return `<button type="button" data-topic-domain-id="${escapeHtml(d.id)}" class="${cls}" title="Bấm để dump loạt ý tưởng mới nhất, không trùng lặp về ${escapeHtml(d.label)}">${escapeHtml(d.label)}</button>`;
            })
            .join('');
    }

    function renderHooksBox() {
        const box = document.getElementById('st-hooks-box');
        if (!box) return;
        if (!Array.isArray(currentHooks) || currentHooks.length === 0) {
            box.classList.add('hidden');
            box.innerHTML = '';
            return;
        }
        box.classList.remove('hidden');
        box.innerHTML = `
            <div class="text-[11px] font-extrabold text-[#c2410c] dark:text-[#fdba74]">⚡ Chọn A/B Hook 3 giây đầu (click để thay vào Cảnh 1 / Headline):</div>
            <div class="flex flex-col gap-1.5">
                ${currentHooks
                    .map(
                        (h, i) =>
                            `<button type="button" data-pick-hook="${i}" class="text-left px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#12100e] border border-[#e7dbc6] dark:border-white/15 hover:border-[#facc15] text-[11px] font-semibold text-[#1c1917] dark:text-[#fffdf8] cursor-pointer transition"><span class="font-mono font-black text-[#ea580c] mr-1">#${i + 1}</span>${escapeHtml(h)}</button>`
                    )
                    .join('')}
            </div>`;
    }

    // ---- Step 1: 1-Click Unified AI Pack (1 Single API Call) ----
    async function handleGenerateUnifiedPack() {
        const topicEl = document.getElementById('st-topic-input');
        const topic = topicEl?.value.trim() || currentTitle;
        const btn = document.getElementById('btn-st-gen-pack');
        if (!topic) {
            App.toast.show('Hãy nhập chủ đề hoặc ý tưởng ở Mục 1 trước nhé!', 'warning');
            topicEl?.focus();
            return;
        }
        if (!btn || btn.disabled) return;

        btn.disabled = true;
        const prevHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang tạo trọn gói...</span>';

        if (abortCtrl) abortCtrl.abort();
        abortCtrl = new AbortController();

        const fmt = getFormatMeta();
        const durSpec = getEffectiveDurationSpec();
        const tone = document.getElementById('st-tone')?.value || 'comedy-45s';
        const useGrounding = Boolean(document.getElementById('st-use-grounding')?.checked);
        const durationTarget = isVideoFormat() ? `${durSpec.recommendedSec}s` : '0s';
        const bible = document.getElementById('st-brand-bible')?.value.trim() ?? '';

        try {
            setStudioProgress(25, `AI đang viết trọn gói ${fmt.label}${useGrounding ? ' + Google Search Grounding' : ''}...`);
            const pack = await App.geminiApi.generateUnifiedProductionPack({
                topic,
                pillar: currentPillar,
                format: currentFormat,
                tone,
                aspectRatio: currentAspectRatio,
                durationTarget,
                sceneCount: durSpec.sceneCount,
                consistencyBible: bible,
                useGrounding,
                signal: abortCtrl.signal
            });

            currentProjectId = `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
            currentTitle = pack.title || topic;
            currentHeadline = pack.headline || currentTitle;
            currentSubheadline = pack.subheadline || '';
            currentBadgeText = pack.badgeText || currentPillar;
            currentPostText = pack.postText || '';
            currentHashtags = pack.hashtags || currentHashtags;
            currentHooks = Array.isArray(pack.hooks) ? pack.hooks : [];
            currentThumbnailHeadline = pack.thumbnailHeadline || currentHeadline;
            currentThumbnailPrompt = pack.thumbnailPrompt || pack.visualPrompts?.[0] || '';

            if (isCarouselFormat()) {
                currentSlideIdx = 0;
                currentSlides = Array.isArray(pack.slides) && pack.slides.length > 0
                    ? pack.slides.map((sl) => ({ ...sl, bgImg: null }))
                    : [{ headline: currentHeadline, subheadline: currentSubheadline, body: currentPostText, visualPrompt: pack.visualPrompts?.[0] || '', bgImg: null }];
                if (currentSlides[0]) {
                    currentHeadline = currentSlides[0].headline || currentHeadline;
                    currentSubheadline = currentSlides[0].subheadline || currentSubheadline;
                    currentPostText = currentSlides[0].body || currentPostText;
                }
            } else {
                currentSlides = [];
            }

            const titleInput = document.getElementById('st-title-input');
            if (titleInput) titleInput.value = currentTitle;
            const headInput = document.getElementById('st-headline-input');
            if (headInput) headInput.value = currentHeadline;
            const subInput = document.getElementById('st-subheadline-input');
            if (subInput) subInput.value = currentSubheadline;
            const postArea = document.getElementById('st-post-text-input');
            if (postArea) postArea.value = currentPostText;
            const capArea = document.getElementById('st-social-caption');
            if (capArea) capArea.value = [pack.postText || currentPostText, currentHashtags].filter(Boolean).join('\n\n');

            if (Array.isArray(pack.scenes) && pack.scenes.length > 0) {
                clearAllFlowSlots();
                const targetTotalSec = durSpec.recommendedSec || fmt.recommendedSec || 45;
                const wps = getFormatMeta().wordsPerSec || 2.6;
                sceneRows = pack.scenes.map((line, i) => {
                    const roleMatch = line.match(/^\[([^\]]+)\]/);
                    let voiceRole = 'narrator';
                    if (roleMatch && /mèo/i.test(roleMatch[1])) voiceRole = 'cat';
                    else if (roleMatch && /nam/i.test(roleMatch[1])) voiceRole = 'male';
                    else if (roleMatch && /nữ/i.test(roleMatch[1])) voiceRole = 'female';
                    const wc = String(line || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim().split(/\s+/).filter(Boolean).length;
                    const fallbackDur = Math.max(2.8, Math.round((targetTotalSec / Math.max(1, pack.scenes.length)) * 10) / 10);
                    const estDur = wc > 0 ? Math.max(2.4, Math.round((wc / wps) * 10) / 10) : fallbackDur;
                    return {
                        text: line,
                        voiceRole,
                        keyframePrompt: '',
                        visualPrompt: pack.visualPrompts?.[i] || '',
                        duration: estDur
                    };
                });
            } else if (pack.visualPrompts?.[0]) {
                clearAllFlowSlots();
                if (!sceneRows[0]) sceneRows[0] = { text: currentHeadline, voiceRole: 'narrator', keyframePrompt: '', visualPrompt: '', duration: 4 };
                sceneRows[0].visualPrompt = pack.visualPrompts[0];
            }

            renderHooksBox();
            renderSceneRowsDOM();
            renderVisualMediaSlots();
            renderTimelineSceneChips();
            redrawStagePreview();
            persistActiveDraft();
            const sourceNote = pack.sources?.length ? ` (đã kiểm chứng ${pack.sources.length} nguồn Google)` : '';
            setStudioProgress(100, `Đã tạo xong gói ${fmt.label}: "${currentTitle}"${sourceNote}!`, 'done');
            setStep(2, { scroll: true });
            App.toast.show(`Đã tạo trọn gói ${fmt.label}!`);
        } catch (err) {
            if (err.name === 'AbortError') return;
            setStudioProgress(0, err.message || 'Không tạo được gói nội dung.', 'error');
            if (err.code === 'INVALID_API_KEY') {
                App.toast.show(err.message, 'warning', {
                    actionLabel: 'Cài Key',
                    onAction: () => App.spaRouter?.navigate?.('brand')
                });
            } else {
                App.toast.show(err.message || 'Lỗi tạo trọn gói.', 'error');
            }
        } finally {
            btn.disabled = false;
            btn.innerHTML = prevHtml;
        }
    }

    let lastTrendDomain = null;

    async function handleFetchTrends(domainOpt = null) {
        const btn = document.getElementById('btn-st-trends');
        const box = document.getElementById('st-trends-box');
        if (!box) return;
        if (btn?.disabled) return;
        const domain = domainOpt || lastTrendDomain || { id: 'any', label: '🔥 Tin Nóng & Chủ Đề Cuộc Sống', niche: 'all', rssQuery: '' };
        lastTrendDomain = domain;

        const chipBtn = domain.id ? document.querySelector(`[data-topic-domain-id="${domain.id}"]`) : null;
        const prevBtn = btn ? btn.innerHTML : '';
        const prevChip = chipBtn ? chipBtn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang quét tin mới...';
        }
        if (chipBtn) {
            chipBtn.disabled = true;
            chipBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i>${escapeHtml(domain.label)}`;
        }
        box.classList.remove('hidden');
        box.innerHTML = `<div class="text-xs font-bold text-[#ea580c] flex items-center gap-2"><i class="fa-solid fa-spinner fa-spin"></i><span>Đang lấy tin &amp; ý tưởng mới nhất về "${escapeHtml(domain.label)}" (chống trùng lặp)...</span></div>`;

        try {
            const customQ = document.getElementById('st-topic-input')?.value.trim();
            const res = await App.geminiApi.fetchDailyTrendsAndNews({
                niche: domain.niche || 'all',
                topicLabel: domain.id === 'any' && customQ ? customQ : domain.rssQuery || domain.label,
                customQuery: domain.id === 'any' ? '' : domain.rssQuery || '',
                forceRefresh: true
            });
            const items = res?.items || [];
            if (items.length === 0) {
                box.innerHTML = `<div class="text-xs font-bold text-[#b45309]">Chưa còn tin mới chưa trùng lúc này. Thử bấm quét lại hoặc đổi chủ đề khác nhé!</div>`;
                return;
            }
            // Pre-fill top unseen live idea into topic input for instant 1-click creation
            const topicEl = document.getElementById('st-topic-input');
            if (topicEl && items[0]?.title) {
                topicEl.value = items[0].title;
            }
            const modeTag = res.sourceType === 'gemini-search'
                ? 'Google Search Real-Time'
                : res.sourceType === 'rss-ai'
                    ? 'Báo Chí Trực Tiếp + AI'
                    : 'Báo Chí Trực Tiếp (Cài API Key để AI viết kịch bản)';

            box.innerHTML = `
                <div class="flex items-center justify-between gap-2 flex-wrap">
                    <span class="text-[11px] font-black text-[#181412] dark:text-[#facc15]">🔥 ${escapeHtml(domain.label)} · ${escapeHtml(modeTag)} (${escapeHtml(res.dateDisplay || '')})</span>
                    <div class="flex items-center gap-2">
                        <button type="button" id="btn-st-more-trends" class="h-7 px-2.5 rounded-lg bg-[#fff8dc] dark:bg-[#3a2f14] border border-[#facc15] text-[11px] font-black text-[#181412] dark:text-[#fde047] cursor-pointer">🔄 Dump thêm loạt mới</button>
                        <button type="button" id="btn-st-close-trends" class="text-[11px] font-bold text-[#57534e] hover:underline cursor-pointer">Đóng</button>
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    ${items
                        .map((it, idx) => {
                            const srcUrl = it.sources?.[0]?.url || '';
                            return `
                        <div data-pick-trend="${idx}" role="button" tabindex="0" class="text-left p-2.5 rounded-xl bg-white dark:bg-[#12100e] border border-[#e7dbc6] dark:border-white/15 hover:border-[#ff5a1f] space-y-1 cursor-pointer transition">
                            <div class="text-xs font-extrabold text-[#181412] dark:text-[#fffdf8] line-clamp-2">${escapeHtml(it.title)}</div>
                            <div class="text-[10px] text-[#57534e] dark:text-[#d6c6ac] line-clamp-2">${escapeHtml(it.factSummary || it.hook || '')}</div>
                            <div class="flex items-center justify-between gap-2 text-[10px] font-mono">
                                <span class="text-[#ea580c] truncate">${escapeHtml(it.sourceNote || '')}</span>
                                ${srcUrl ? `<a href="${escapeHtml(srcUrl)}" target="_blank" rel="noopener noreferrer" data-trend-ext-link="1" class="text-[#2563eb] dark:text-[#60a5fa] hover:underline shrink-0">Nguồn ↗</a>` : ''}
                            </div>
                        </div>`;
                        })
                        .join('')}
                </div>`;
            box._trendItems = items;
            App.toast.show(`Đã dump ${items.length} ý tưởng mới nhất về ${domain.label}!`);
        } catch (err) {
            box.innerHTML = `<div class="text-xs font-bold text-rose-600">${escapeHtml(err.message || 'Không tải được tin mới lúc này.')}</div>`;
            App.toast.show(err.message || 'Không tải được xu hướng hôm nay.', 'warning');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = prevBtn;
            }
            if (chipBtn) {
                chipBtn.disabled = false;
                chipBtn.innerHTML = prevChip;
            }
        }
    }

    async function handleGenerateSeries() {
        const topicEl = document.getElementById('st-topic-input');
        const topic = topicEl?.value.trim() || currentTitle;
        if (!topic) {
            App.toast.show('Hãy nhập chủ đề trước khi tạo Series nhiều tập!', 'warning');
            topicEl?.focus();
            return;
        }
        const btn = document.getElementById('btn-st-series');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const prev = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang tạo Series...';
        try {
            const tone = document.getElementById('st-tone')?.value || 'comedy-45s';
            const series = await App.geminiApi.generateConnectedSeries({ topic, episodeCount: 3, scenesPerEp: 5, tone });
            const eps = series?.episodes || [];
            if (eps.length === 0) throw new Error('Không tạo được tập nào.');

            const cadence = App.brandKit?.getActiveProfile?.()?.scheduleCadence || { slots: ['11:30', '20:00'], restDay: 0 };
            const slots = buildWeeklyScheduleSlots(getDefaultTomorrowSchedule(11, 30), eps.length, cadence);
            const batch = eps.map((ep, idx) => ({
                id: `ser-${Date.now()}-${idx}`,
                seriesTitle: series.seriesTitle,
                episodeNumber: ep.episodeNumber || idx + 1,
                totalEpisodes: eps.length,
                title: ep.title,
                format: currentFormat,
                aspectRatio: currentAspectRatio,
                status: 'scheduled',
                schedule: slots[idx] || getDefaultTomorrowSchedule(11, 30),
                hook: ep.hook || ep.scenes?.[0] || '',
                body: (ep.scenes || []).slice(1, -1).map((s) => `• ${s}`).join('\n'),
                cta: ep.cta || ep.scenes?.[ep.scenes.length - 1] || '',
                scenes: ep.scenes || [],
                hashtags: ep.hashtags || ''
            }));
            App.store.batchUpsertUserScripts(batch);
            openPayloadFromStore(batch[0]);
            App.toast.show(`Đã tạo Series "${series.seriesTitle}" (${eps.length} tập) & đưa vào Lịch 2×6! Mở Tập 1 trong Xưởng.`);
        } catch (err) {
            App.toast.show(err.message || 'Không tạo được Series.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    // ---- Step 3: Generate Post Card / Carousel / Omni Video / Lyria Music / Google Flow Prompts ----
    async function handleGeneratePostCardImage() {
        const btn = document.getElementById('btn-st-gen-post-img');
        if (!btn || btn.disabled) return;
        const bible = document.getElementById('st-brand-bible')?.value.trim() || App.brandKit?.getCharacterBible?.() || '';
        const promptText = sceneRows[0]?.visualPrompt || `${bible ? bible + '. ' : ''}Editorial illustration for: ${currentHeadline}. Warm lighting, crisp composition, no text inside image.`;
        btn.disabled = true;
        const prev = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang vẽ ảnh AI...</span>';
        try {
            const res = await App.geminiApi.fetchSceneImageDataUrl({
                promptText,
                aspectRatio: currentAspectRatio,
                useGrounding: Boolean(document.getElementById('st-use-grounding')?.checked)
            });
            if (res?.dataUrl) {
                const img = await App.mediaEngine.loadImageFromUrl(res.dataUrl);
                setCurrentPostBg(img, '');
                redrawStagePreview();
                App.toast.show(res.fromCache ? 'Đã tải ảnh từ bộ nhớ đệm (0 tốn quota)!' : 'Đã vẽ xong ảnh minh họa từ Nano Banana 2.1!');
            } else {
                App.toast.show('AI không trả về dữ liệu ảnh hợp lệ.', 'error');
            }
        } catch (err) {
            App.toast.show(err.message || 'Không thể vẽ ảnh AI lúc này.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    async function handleGenerateCarouselImages() {
        if (!isCarouselFormat() || currentSlides.length === 0) return;
        const btn = document.getElementById('btn-st-gen-carousel-imgs');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const prev = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang vẽ slides...</span>';
        try {
            let anchorRef = '';
            for (let i = 0; i < currentSlides.length; i++) {
                const sl = currentSlides[i];
                setStudioProgress(Math.round(((i + 0.5) / currentSlides.length) * 100), `Nano Banana 2.1 đang vẽ Slide ${i + 1}/${currentSlides.length}...`);
                const p = sl.visualPrompt || `${sl.headline}. ${sl.body}. Clean editorial illustration, no text inside image.`;
                const res = await App.geminiApi.fetchSceneImageDataUrl({
                    promptText: p,
                    aspectRatio: currentAspectRatio,
                    referenceImageDataUrls: anchorRef ? [anchorRef] : []
                });
                if (res?.dataUrl) {
                    if (!anchorRef) anchorRef = res.dataUrl;
                    sl.bgImg = await App.mediaEngine.loadImageFromUrl(res.dataUrl);
                }
            }
            redrawStagePreview();
            setStudioProgress(100, `Đã vẽ xong ${currentSlides.length} ảnh nền Carousel đồng bộ!`, 'done');
            App.toast.show(`Đã vẽ xong ảnh cho ${currentSlides.length} slide Carousel!`);
        } catch (err) {
            setStudioProgress(0, err.message || 'Lỗi vẽ ảnh Carousel.', 'error');
            App.toast.show(err.message || 'Lỗi vẽ ảnh Carousel.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    async function handleGenerateOmniClips() {
        if (sceneRows.length === 0) {
            App.toast.show('Hãy tạo kịch bản ở Mục 2 trước!', 'warning');
            return;
        }
        const btn = document.getElementById('btn-st-gen-omni');
        if (btn && btn.disabled) return;
        const prev = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang dựng Omni...</span>';
        }
        if (abortCtrl) abortCtrl.abort();
        abortCtrl = new AbortController();
        try {
            let generated = 0;
            for (let i = 0; i < sceneRows.length; i++) {
                if (flowSlots[i]?.videoEl) continue;
                setStudioProgress(Math.round(((i + 0.4) / sceneRows.length) * 100), `Gemini Omni 1.2 Flash đang tạo clip Cảnh ${i + 1}/${sceneRows.length}...`);
                const promptText = buildVietnameseFlowPrompt(sceneRows[i], i);
                const res = await App.geminiApi.generateOmniVideoClip({
                    promptText,
                    aspectRatio: currentAspectRatio,
                    durationSec: sceneRows[i].duration,
                    signal: abortCtrl.signal
                });
                if (res?.dataUrl) {
                    await loadDataUrlIntoSlot(res.dataUrl, i, true);
                    generated++;
                }
            }
            document.getElementById('st-flow-2options-box')?.classList.add('hidden');
            renderVisualMediaSlots();
            setStudioProgress(100, `Đã tạo xong ${generated} clip bằng Gemini Omni 1.2 Flash!`, 'done');
            App.toast.show(`Đã tạo ${generated} clip video AI (Omni 1.2 Flash)!`);
        } catch (err) {
            if (err.name === 'AbortError') return;
            setStudioProgress(0, err.message || 'Lỗi tạo video Omni 1.2 Flash.', 'error');
            App.toast.show(err.message || 'Lỗi tạo video Gemini Omni 1.2 Flash.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        }
    }

    async function handleGenerateLyriaBgm() {
        const btn = document.getElementById('btn-st-gen-lyria');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const prev = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang sáng tác...';
        try {
            const tone = document.getElementById('st-tone')?.value || 'comedy-45s';
            const moodPromptMap = {
                'comedy-45s': 'Playful quirky pizzicato strings and upbeat marimba background loop for a funny short storytelling video, clean instrumental, no vocals',
                viral: 'Energetic modern electronic pop beat with crisp percussion for viral short-form video, instrumental only, no vocals',
                funny: 'Bouncy comedic bassline and light funk guitar groove, cheerful instrumental background music, no vocals',
                drama: 'Tense cinematic atmospheric synth pulse and subtle strings for dramatic storytelling, instrumental only',
                healing: 'Warm gentle acoustic guitar and soft lo-fi piano melody, cozy relaxing background music, no vocals'
            };
            const promptText = `${moodPromptMap[tone] || moodPromptMap['comedy-45s']}. Topic mood: ${currentTitle || currentPillar}`;
            const lyriaRes = await App.geminiApi.generateLyriaMusic({
                promptText,
                fullSong: currentFormat === 'long-video'
            });
            const ctxA = App.mediaEngine.unlockAudioSync({ skipHtmlAudio: true });
            const decoded = await ctxA.decodeAudioData(lyriaRes.buffer.slice(0));
            App.mediaEngine.setCustomBgmBuffer?.(decoded, 'Lyria AI');
            const bgmSel = document.getElementById('st-bgm');
            if (bgmSel) bgmSel.value = 'custom';
            App.toast.show(lyriaRes.fromCache ? 'Đã nạp nhạc nền Lyria AI từ cache!' : 'Đã sáng tác nhạc nền AI Lyria không bản quyền!');
        } catch (err) {
            App.toast.show(err.message || 'Lyria AI yêu cầu Paid Tier trên Google AI Studio.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    async function handleGenerateFlowPrompts() {
        const btn = document.getElementById('btn-st-gen-flow');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const prev = btn.innerHTML;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang viết ${sceneRows.length} Prompt Flow...</span>`;
        if (promptAbortCtrl) promptAbortCtrl.abort();
        promptAbortCtrl = new AbortController();

        try {
            const items = await App.geminiApi.generateGoogleFlowPrompts({
                title: currentTitle,
                scenes: sceneRows.map((r) => r.text),
                consistencyBible: document.getElementById('st-brand-bible')?.value.trim() || App.brandKit?.getCharacterBible?.() || '',
                tone: document.getElementById('st-tone')?.value || 'comedy-45s',
                aspectRatio: currentAspectRatio,
                signal: promptAbortCtrl.signal
            });
            items.forEach((it, idx) => {
                if (sceneRows[idx]) {
                    if (it?.keyframePrompt) sceneRows[idx].keyframePrompt = it.keyframePrompt;
                    if (it?.veoPrompt) sceneRows[idx].visualPrompt = it.veoPrompt;
                }
            });
            renderVisualMediaSlots();
            persistActiveDraft();
            const adv = document.getElementById('st-advanced-visual-details');
            if (adv) adv.open = true;
            App.toast.show(`Đã sinh ${items.length} bộ Prompt Ảnh gốc + Motion Google Flow chuẩn ${currentAspectRatio}!`);
        } catch (err) {
            if (err.name !== 'AbortError') App.toast.show(err.message || 'Không sinh được prompt Flow.', 'warning');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    function ensureSocialIntroOutroIfNeeded() {
        const autoToggle = document.getElementById('st-auto-intro-outro');
        if (autoToggle && !autoToggle.checked) return;
        if (!Array.isArray(sceneRows) || sceneRows.length === 0) return;

        const channelName = String(App.brandKit?.getActiveProfile?.()?.channelName || 'kênh').trim();
        let changed = false;

        // 1. Ensure snappy opening greeting on Scene 1 while keeping the 0-3s hook fast
        const firstText = String(sceneRows[0]?.text || '').trim();
        if (firstText && !/(xin chào|chào cả nhà|chào các bạn|chào bạn|chào mọi người|hello|hi cả nhà)/i.test(firstText)) {
            const rolePrefixMatch = firstText.match(/^(\[[^\]]+\]\s*[:\-–]?\s*)/);
            const prefix = rolePrefixMatch ? rolePrefixMatch[1] : '';
            const body = rolePrefixMatch ? firstText.slice(prefix.length).trim() : firstText;
            sceneRows[0].text = `${prefix}Chào cả nhà! ${body}`.trim();
            changed = true;
        }

        // 2. Ensure engaging Outro + Goodbye + Follow/Comment CTA at the end
        const lastText = String(sceneRows[sceneRows.length - 1]?.text || '').trim();
        if (lastText && !/(tạm biệt|hẹn gặp lại|follow|theo dõi|đăng ký|bình luận|comment|chia sẻ|share|thả tim)/i.test(lastText)) {
            sceneRows.push({
                text: `Bạn đã từng gặp tình huống này chưa? Hãy bình luận bên dưới, thả tim và bấm Follow ${channelName} để đón xem video mới nhé. Tạm biệt và hẹn gặp lại!`,
                voiceRole: sceneRows[sceneRows.length - 1]?.voiceRole || 'narrator',
                keyframePrompt: '',
                visualPrompt: '',
                duration: 4.5
            });
            changed = true;
        }

        if (changed) {
            renderSceneRowsDOM();
            renderVisualMediaSlots();
            renderTimelineSceneChips();
            persistActiveDraft();
        }
    }

    // ---- Step 4: Build Audio-Locked Video (Reuses ttsService + IDB Cache + mediaEngine) ----
    async function handleBuildVideo() {
        if (!isVideoFormat()) {
            redrawStagePreview();
            setStep(5);
            return;
        }
        ensureSocialIntroOutroIfNeeded();
        const texts = sceneRows.map((r) => String(r.text || '').trim()).filter(Boolean);
        if (texts.length === 0) {
            App.toast.show('Hãy nhập lời thoại ở Mục 2 trước!', 'warning');
            return;
        }
        const btn = document.getElementById('btn-st-build-video');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const prev = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang dựng giọng & cảnh...</span>';

        if (abortCtrl) abortCtrl.abort();
        abortCtrl = new AbortController();
        const signal = abortCtrl.signal;

        const ttsEngine = document.getElementById('st-tts-engine')?.value || 'vi-local';
        const defaultVoice = document.getElementById('st-voice')?.value || 'Aoede';
        const visualStyle = document.getElementById('st-visual-style')?.value || 'ai-layered-2d';
        const subStyle = document.getElementById('st-subtitles')?.value || 'brand-yellow';
        const bgmStyle = document.getElementById('st-bgm')?.value || 'upbeat';
        const speedRate = parseFloat(document.getElementById('st-speed')?.value || '1.0') || 1.0;

        try {
            const uploadedMediaCount = sceneRows.filter((_, idx) => Boolean(flowSlots[idx]?.videoEl || flowSlots[idx]?.imageObj)).length;
            const flow2OptBox = document.getElementById('st-flow-2options-box');
            if (flow2OptBox) flow2OptBox.classList.add('hidden');
            if (visualStyle === 'google-flow' && uploadedMediaCount === 0) {
                if (flow2OptBox) flow2OptBox.classList.remove('hidden');
                setStep(3, { scroll: true });
                setStudioProgress(0, 'Chưa có clip Google Flow — hãy chọn 1 trong 2 Option ngay ở Mục 3.', 'error');
                App.toast.show('Chọn 1 trong 2 Option ở Mục 3: Mở Google Flow lấy clip HOẶC 1-click dựng luôn Explainer Pro ($0)!', 'warning', { duration: 5500 });
                return;
            }

            const allUploadedAudioReady = sceneRows.every((_, idx) => Boolean(flowSlots[idx]?.audioBuffer));
            const needsCloudKey = !allUploadedAudioReady && ttsEngine !== 'voicebox' && ttsEngine !== 'vi-local';
            const hasCloudKey = Boolean(App.geminiApi?.hasGeminiAuth?.() || App.store.getState().apiKey?.trim() || App.store.getState().proxyUrl?.trim());
            if (needsCloudKey && !hasCloudKey) {
                setStudioProgress(0, 'Chưa có Gemini API Key — hãy chọn Tiếng Việt Vercel ($0), tải file giọng .WAV hoặc cài Gemini Key.', 'error');
                App.toast.show('Hãy chọn "Tiếng Việt Vercel ($0)", tải file giọng .WAV ở Mục 3, hoặc nhập Gemini Key.', 'warning', {
                    actionLabel: 'Cài Key',
                    onAction: () => App.spaRouter?.navigate?.('brand')
                });
                return;
            }

            if (visualStyle === '3d-cinema' && App.stage3d?.ensureReady) {
                setStudioProgress(12, 'Đang khởi động sân khấu 3D WebGL...');
                await App.stage3d.ensureReady();
            }

            const audioCtx = App.mediaEngine.unlockAudioSync();
            App.mediaEngine.setAspectRatio?.(currentAspectRatio);
            App.mediaEngine.setSubtitleStyle?.(subStyle === 'off' ? 'brand-yellow' : subStyle);

            const effectiveVoice = ttsEngine === 'voicebox'
                ? (document.getElementById('st-voicebox-profile')?.value || 'default')
                : defaultVoice;

            setStudioProgress(20, allUploadedAudioReady
                ? 'Đang khớp giọng đọc riêng vào từng cảnh...'
                : ttsEngine === 'vi-local'
                    ? 'Đang tổng hợp giọng Tiếng Việt Neural ($0) + WordBoundary...'
                    : ttsEngine === 'voicebox'
                        ? 'Đang gọi Voicebox Local AI tổng hợp giọng đọc...'
                        : 'Đang gọi AI tổng hợp giọng đọc thật (ưu tiên cache IndexedDB)...');

            const ttsRes = await App.ttsService.synthesizeMultiVoiceBeats({
                beats: sceneRows.map((r, idx) => ({
                    text: r.text,
                    voiceRole: r.voiceRole,
                    customAudioBuffer: flowSlots[idx]?.audioBuffer || null
                })),
                ttsEngine,
                defaultVoice: effectiveVoice,
                audioCtx,
                signal,
                onProgress: (runIdx, totalRuns) => {
                    setStudioProgress(20 + Math.round((runIdx / Math.max(1, totalRuns)) * 35), `Đang thu giọng nhóm ${runIdx}/${totalRuns}...`);
                }
            });
            const buffers = ttsRes.buffers || [];
            const wordTimingsList = Array.isArray(ttsRes.wordTimings) ? ttsRes.wordTimings : [];
            const hasRealFlags = Array.isArray(ttsRes.hasReal) ? ttsRes.hasReal : buffers.map(Boolean);
            const spokenTexts = ttsRes.spokenTexts || sceneRows.map((r) => r.text);
            const lastTtsErr = ttsRes.errorReason || '';
            const realCount = hasRealFlags.filter(Boolean).length;

            if (realCount === 0) {
                throw new App.geminiApi.ApiError(
                    'TTS_FAILED',
                    lastTtsErr || 'AI không tạo được âm thanh giọng đọc cho kịch bản này. Vui lòng kiểm tra API Key hoặc đổi Engine giọng khác.'
                );
            }
            if (realCount < sceneRows.length) {
                throw new App.geminiApi.ApiError(
                    'TTS_PARTIAL_FAILED',
                    `Chỉ thu được giọng AI cho ${realCount}/${sceneRows.length} cảnh (${lastTtsErr || 'API bị gián đoạn'}). Đã dừng để tránh video bị mất tiếng.`
                );
            }

            setStudioProgress(65, 'Đang đồng bộ hình ảnh / Flow khớp từng mili-giây giọng nói...');
            const channelName = String(App.brandKit?.getActiveProfile?.()?.channelName || 'Chuyện Gì Cũng Kể').trim();
            const cueHistory = { recentLayouts: [], recentBackdrops: [], recentProps: [], prevCast: '', isLastScene: false };
            const builtScenes = sceneRows.map((row, idx) => {
                const buf = buffers[idx];
                const slot = flowSlots[idx] || {};
                const dur = Math.max(0.6, buf.duration / speedRate);
                const sceneText = spokenTexts[idx] || row.text;
                const isLast = idx === sceneRows.length - 1;
                const motionCue = App.motionGraphics?.analyzeSceneVisualCue
                    ? App.motionGraphics.analyzeSceneVisualCue(
                          sceneText,
                          idx,
                          currentTitle || texts[0],
                          { ...cueHistory, isLastScene: isLast },
                          slot.videoEl || slot.imageObj ? 'photo' : visualStyle
                      )
                    : null;
                if (motionCue) {
                    cueHistory.recentLayouts = [...cueHistory.recentLayouts.slice(-2), motionCue.layout];
                    cueHistory.recentBackdrops = [...cueHistory.recentBackdrops.slice(-2), motionCue.backdrop];
                    if (motionCue.props?.[0]) {
                        cueHistory.recentProps = [...cueHistory.recentProps.slice(-2), motionCue.props[0]];
                    }
                    cueHistory.prevCast = motionCue.cast || '';
                }

                if (visualStyle === 'explainer-pro' && motionCue && App.explainerTemplates?.pickLayoutForScene && !slot.videoEl && !slot.imageObj) {
                    motionCue.layout = App.explainerTemplates.pickLayoutForScene(sceneText, idx, sceneRows.length);
                }

                return {
                    text: sceneText,
                    voiceRole: row.voiceRole,
                    duration: dur,
                    audioBuffer: buf,
                    wordTimings: wordTimingsList[idx] || null,
                    playbackRate: speedRate,
                    speechRate: speedRate,
                    visualStyle: slot.videoEl || slot.imageObj ? 'photo' : visualStyle,
                    visualPrompt: row.visualPrompt || '',
                    motionCue,
                    artTheme: motionCue?.artTheme || 'comic-pop',
                    motionType: MOTION_TYPES[idx % MOTION_TYPES.length],
                    imageObj: slot.imageObj || null,
                    videoEl: slot.videoEl || null,
                    isFirstScene: idx === 0,
                    isLastScene: isLast,
                    channelName,
                    showSubtitles: subStyle !== 'off',
                    subtitleStyle: subStyle === 'off' ? 'brand-yellow' : subStyle
                };
            });

            const hasAnyTextAuth = Boolean(
                App.geminiApi?.hasGeminiAuth?.() ||
                App.store.getState().apiKey?.trim() ||
                App.store.getState().proxyUrl?.trim() ||
                App.store.getState().openaiKey?.trim()
            );

            if (visualStyle === 'ai-cartoon' && hasCloudKey) {
                const needPrompts = builtScenes.some((sc, idx) => !flowSlots[idx]?.imageObj && !sc.visualPrompt);
                if (needPrompts && App.geminiApi?.generateCartoonVisualPrompts) {
                    setStudioProgress(72, 'Đang viết prompt hoạt hình Nano Banana...');
                    const cPrompts = await App.geminiApi.generateCartoonVisualPrompts({
                        title: currentTitle || texts[0],
                        beatTexts: builtScenes.map((s) => s.text),
                        consistencyBible: document.getElementById('st-brand-bible')?.value.trim() || App.brandKit?.getCharacterBible?.() || '',
                        aspectRatio: currentAspectRatio,
                        signal
                    }).catch(() => []);
                    cPrompts.forEach((p, idx) => {
                        if (builtScenes[idx] && p) builtScenes[idx].visualPrompt = p;
                    });
                }
                let anchorImgDataUrl = '';
                for (let idx = 0; idx < builtScenes.length; idx++) {
                    if (flowSlots[idx]?.imageObj || flowSlots[idx]?.videoEl) continue;
                    setStudioProgress(76 + Math.round((idx / builtScenes.length) * 18), `Nano Banana 2.1 đang vẽ Cảnh ${idx + 1}/${builtScenes.length}...`);
                    try {
                        const imgRes = await App.geminiApi.fetchSceneImageDataUrl({
                            promptText: builtScenes[idx].visualPrompt || builtScenes[idx].text,
                            aspectRatio: currentAspectRatio,
                            referenceImageDataUrls: anchorImgDataUrl ? [anchorImgDataUrl] : [],
                            signal
                        });
                        if (imgRes?.dataUrl) {
                            if (!anchorImgDataUrl) anchorImgDataUrl = imgRes.dataUrl;
                            builtScenes[idx].imageObj = await App.mediaEngine.loadImageFromUrl(imgRes.dataUrl);
                        }
                    } catch (imgErr) {
                        if (imgErr.name === 'AbortError' || imgErr.code === 'INVALID_API_KEY') throw imgErr;
                        App.toast.show(imgErr.message || 'Lỗi tạo ảnh Nano Banana — chuyển fallback 2D cho cảnh thiếu.', 'warning');
                        break;
                    }
                }
            } else if (visualStyle === 'ai-layered-2d' && hasAnyTextAuth && App.geminiApi?.generateLayeredAiScenes && App.productionPipeline?.hydrateLayeredAiScenes) {
                setStudioProgress(78, 'Đang gọi AI thiết kế bối cảnh hoạt hình 2D 3 lớp...');
                const toneVal = document.getElementById('st-tone')?.value || 'comedy-45s';
                try {
                    const layeredSpecs = await App.geminiApi.generateLayeredAiScenes({
                        title: currentTitle || texts[0],
                        beats: builtScenes.map((s) => s.text),
                        tone: toneVal,
                        signal
                    });
                    const hydrated = await App.productionPipeline.hydrateLayeredAiScenes(builtScenes, layeredSpecs);
                    builtScenes.forEach((sc, idx) => {
                        if (hydrated?.sceneLayeredData?.[idx]) {
                            sc.layeredAiScene = hydrated.sceneLayeredData[idx];
                            sc.layered2d = hydrated.sceneLayeredData[idx];
                        } else {
                            sc.visualStyle = 'explainer-pro';
                            if (sc.motionCue && App.explainerTemplates?.pickLayoutForScene) {
                                sc.motionCue.layout = App.explainerTemplates.pickLayoutForScene(sc.text, idx, builtScenes.length);
                            }
                        }
                    });
                } catch (layerErr) {
                    if (layerErr?.name === 'AbortError') throw layerErr;
                    console.warn('Layered 2D AI fallback to Explainer/Motion:', layerErr?.message || layerErr);
                    App.toast.show('AI 2D 3 lớp đang bận — tự chuyển sang Explainer/Motion khớp ngữ cảnh để không gián đoạn!', 'warning');
                    builtScenes.forEach((sc, idx) => {
                        if (!sc.videoEl && !sc.imageObj) {
                            sc.visualStyle = App.explainerTemplates?.pickLayoutForScene ? 'explainer-pro' : 'motion';
                            if (sc.motionCue && App.explainerTemplates?.pickLayoutForScene) {
                                sc.motionCue.layout = App.explainerTemplates.pickLayoutForScene(sc.text, idx, builtScenes.length);
                            }
                        }
                    });
                }
            } else if (['motion', 'ui-motion', '3d-cinema', 'explainer-pro'].includes(visualStyle) && hasAnyTextAuth && App.geminiApi?.generateMultiBeatStoryboard) {
                setStudioProgress(78, 'AI đang đạo diễn phân cảnh khớp từng câu thoại...');
                const sb = await App.geminiApi.generateMultiBeatStoryboard({
                    title: currentTitle || texts[0],
                    beatTexts: builtScenes.map((s) => s.text),
                    visualStyle,
                    signal
                }).catch(() => null);
                if (Array.isArray(sb)) {
                    builtScenes.forEach((sc, idx) => {
                        if (!sb[idx]) return;
                        const preservedLayout = visualStyle === 'explainer-pro' ? sc.motionCue?.layout : sb[idx].layout;
                        sc.motionCue = {
                            ...sc.motionCue,
                            ...sb[idx],
                            ...(preservedLayout ? { layout: preservedLayout } : {})
                        };
                    });
                }
            }

            App.mediaEngine.setScenes(builtScenes, currentTitle || texts[0]);

            // Save draft to recentProjects & active draft
            App.store.saveRecentProject({
                id: ensureProjectId(),
                title: currentTitle || texts[0],
                format: currentFormat,
                aspectRatio: currentAspectRatio,
                scenes: sceneRows.map((r) => r.text),
                visualPrompts: sceneRows.map((r) => r.visualPrompt || ''),
                keyframePrompts: sceneRows.map((r) => r.keyframePrompt || ''),
                visualStyle,
                voice: defaultVoice,
                bgm: bgmStyle,
                hashtags: currentHashtags,
                duration: Math.round(App.mediaEngine.getTotalDuration())
            });
            persistActiveDraft();

            renderTimelineSceneChips();
            setStudioProgress(100, `Hoàn tất ${realCount}/${sceneRows.length} cảnh với 100% giọng & hình ảnh AI! Thời lượng ${formatTimeMMSS(App.mediaEngine.getTotalDuration())}.`, 'done');
            App.mediaEngine.startPlayback({ startAt: 0, bgmStyle });
        } catch (err) {
            if (err.name === 'AbortError') return;
            setStudioProgress(0, err.message || 'Lỗi dựng video.', 'error');
            App.toast.show(err.message || 'Lỗi dựng video.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    // ---- Step 5: Export Full HD MP4 / PNG / SRT / CapCut ZIP ----
    async function handleExportMp4() {
        const scenes = App.mediaEngine.getScenes();
        if (!scenes.length) {
            App.toast.show('Hãy bấm "Dựng Giọng & Video" bên dưới khung xem trước!', 'warning');
            return;
        }
        const btn = document.getElementById('btn-st-export-mp4');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const prev = btn.innerHTML;
        const quality = document.getElementById('st-export-quality')?.value || '1080p';
        const bgmStyle = document.getElementById('st-bgm')?.value || 'upbeat';

        const finishDownload = (blob, mimeType) => {
            const ext = String(mimeType || '').includes('mp4') ? 'mp4' : 'webm';
            const slug = (currentTitle || 'chuyen-gi-cung-ke').toLowerCase().replace(/[^a-z0-9]+/g, '-');
            currentExportBlob = blob;
            currentExportFilename = `${slug}-${currentAspectRatio.replace(':', 'x')}.${ext}`;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = currentExportFilename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            setStudioProgress(100, `Đã xuất ${currentExportFilename} (${quality}) thành công!`, 'done');
            App.toast.show(`Đã tải xuống ${currentExportFilename}!`);
        };

        try {
            await App.mediaEngine.prepareForExportSync();
            await App.mediaEngine.prebuildExportAssets?.(bgmStyle, quality);
            const fastRes = await App.mediaEngine.fastExportVideo({
                bgmStyle,
                quality,
                onProgress: (pct, msg) => setStudioProgress(pct, msg || `Đang xuất ${quality}...`)
            });
            if (fastRes?.blob) {
                finishDownload(fastRes.blob, fastRes.mimeType);
                btn.disabled = false;
                btn.innerHTML = prev;
                return;
            }
            App.mediaEngine.startRecordingSync({
                bgmStyle,
                quality,
                onRecordProgress: (pct) => setStudioProgress(pct, `Đang ghi hình ${quality} (${pct}%)...`),
                onRecordError: (err) => {
                    App.toast.show(err?.message || 'Lỗi ghi video.', 'error');
                    btn.disabled = false;
                    btn.innerHTML = prev;
                },
                onRecordComplete: (blob, mimeType) => {
                    finishDownload(blob, mimeType);
                    btn.disabled = false;
                    btn.innerHTML = prev;
                }
            });
        } catch (err) {
            App.toast.show(err.message || 'Không xuất được video.', 'error');
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    async function handleExportPostPng() {
        if (!currentHeadline && !currentTitle && currentSlides.length === 0) {
            App.toast.show('Hãy bấm "AI Viết Trọn Gói" hoặc nhập Headline trước khi xuất ảnh .PNG!', 'warning');
            return;
        }
        const slide = isCarouselFormat() ? currentSlides[currentSlideIdx] : null;
        redrawStagePreview();
        const blob = await App.mediaEngine.exportFrameAsPngBlob({
            mode: 'post-card',
            headline: slide?.headline || currentHeadline || currentTitle,
            subheadline: slide?.subheadline ?? currentSubheadline,
            bodyText: slide?.body || '',
            badgeText: currentBadgeText || currentPillar,
            slideLabel: slide ? `${currentSlideIdx + 1}/${currentSlides.length}` : '',
            bgImageObj: slide?.bgImg || currentPostBgImg,
            ratioKey: currentAspectRatio,
            showMascot: !slide
        });
        if (!blob) {
            App.toast.show('Không xuất được ảnh PNG trên trình duyệt này.', 'error');
            return;
        }
        const slug = (currentTitle || 'post-card').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slug}${slide ? `-slide-${currentSlideIdx + 1}` : ''}-${currentAspectRatio.replace(':', 'x')}.png`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        App.toast.show(slide ? `Đã tải Slide ${currentSlideIdx + 1} (.PNG)!` : 'Đã tải ảnh Post Full HD (.PNG)!');
    }

    async function handleExportCarouselZip() {
        if (!isCarouselFormat() || currentSlides.length === 0) {
            App.toast.show('Hãy bấm "AI Viết Trọn Gói" cho Carousel trước!', 'warning');
            return;
        }
        const btn = document.getElementById('btn-st-export-carousel-zip');
        if (btn && btn.disabled) return;
        const prev = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang xuất .ZIP...';
        }
        try {
            const files = [];
            for (let i = 0; i < currentSlides.length; i++) {
                const sl = currentSlides[i];
                const blob = await App.mediaEngine.exportFrameAsPngBlob({
                    mode: 'post-card',
                    headline: sl.headline || currentTitle,
                    subheadline: sl.subheadline || '',
                    bodyText: sl.body || '',
                    badgeText: currentBadgeText || currentPillar,
                    slideLabel: `${i + 1}/${currentSlides.length}`,
                    bgImageObj: sl.bgImg || currentPostBgImg,
                    ratioKey: currentAspectRatio,
                    showMascot: false
                });
                if (blob) {
                    const bytes = new Uint8Array(await blob.arrayBuffer());
                    files.push({ name: `slide-${String(i + 1).padStart(2, '0')}.png`, bytes });
                }
            }
            const cap = document.getElementById('st-social-caption')?.value || [currentPostText, currentHashtags].filter(Boolean).join('\n\n');
            if (cap) files.push({ name: 'caption.txt', content: cap });
            const zip = App.productionPipeline.createZipBlob(files);
            const slug = (currentTitle || 'carousel').toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const url = URL.createObjectURL(zip);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${slug}-carousel-${files.length - (cap ? 1 : 0)}slides.zip`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            App.toast.show(`Đã xuất bộ Carousel ${currentSlides.length} ảnh (.ZIP)!`);
        } catch (err) {
            App.toast.show(err.message || 'Lỗi xuất Carousel .ZIP.', 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        }
    }

    async function handleExportYouTubeThumbnail() {
        const btn = document.getElementById('btn-st-export-thumb');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const prev = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang tạo Thumbnail 16:9...';
        try {
            let bgImg = currentPostBgImg || flowSlots[0]?.imageObj || null;
            const hasAuth = Boolean(App.store.getState().apiKey?.trim() || App.store.getState().proxyUrl?.trim());
            if (!bgImg && hasAuth && currentThumbnailPrompt) {
                try {
                    const imgRes = await App.geminiApi.fetchSceneImageDataUrl({
                        promptText: currentThumbnailPrompt,
                        aspectRatio: '16:9'
                    });
                    if (imgRes?.dataUrl) bgImg = await App.mediaEngine.loadImageFromUrl(imgRes.dataUrl);
                } catch (_) {}
            }
            const blob = await App.mediaEngine.exportFrameAsPngBlob({
                mode: 'post-card',
                headline: currentThumbnailHeadline || currentHeadline || currentTitle || 'VIDEO MỚI',
                subheadline: currentSubheadline || '',
                badgeText: currentBadgeText || currentPillar,
                bgImageObj: bgImg,
                ratioKey: '16:9',
                showMascot: false
            });
            if (!blob) throw new Error('Không xuất được ảnh Thumbnail.');
            const slug = (currentTitle || 'youtube-thumb').toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${slug}-thumbnail-16x9.png`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            App.toast.show('Đã tải YouTube Thumbnail 16:9 (.PNG)!');
        } catch (err) {
            App.toast.show(err.message || 'Lỗi tạo Thumbnail YouTube.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prev;
        }
    }

    // ---- Step 6: Optimize 3 Platforms & Send to 2x6 Schedule ----
    function handleSaveToPlanner2x6() {
        if (!currentTitle && sceneRows.length === 0 && !currentPostText) {
            App.toast.show('Hãy tạo nội dung từ AI trước khi đưa vào Lịch 2×6!', 'warning');
            return;
        }
        const state = App.store.getState();
        const cadence = App.brandKit?.getActiveProfile?.()?.scheduleCadence || { slots: ['11:30', '20:00'], restDay: 0 };
        const scheduledDates = new Set(
            (state.userScripts || []).filter((s) => s.status === 'scheduled' && s.schedule).map((s) => s.schedule)
        );
        const candidates = buildWeeklyScheduleSlots(getDefaultTomorrowSchedule(11, 30), 28, cadence);
        const nextSlot = candidates.find((s) => !scheduledDates.has(s)) || candidates[0] || getDefaultTomorrowSchedule(11, 30);

        App.store.upsertUserScript({
            id: `cgc-${Date.now()}`,
            title: currentTitle || 'Nội dung mới',
            format: currentFormat,
            aspectRatio: currentAspectRatio,
            status: 'scheduled',
            schedule: nextSlot,
            hook: sceneRows[0]?.text || currentHeadline,
            body: isVideoFormat() ? sceneRows.slice(1, -1).map((r) => `• ${r.text}`).join('\n') : currentPostText,
            cta: sceneRows[sceneRows.length - 1]?.text || currentSubheadline,
            scenes: sceneRows.map((r) => r.text),
            hashtags: currentHashtags
        });
        App.toast.show(`Đã đưa "${currentTitle}" vào Lịch 2×6 lúc ${nextSlot.replace('T', ' ')}!`);
    }

    function openPayloadFromStore(payload = {}, { skipPersist = false, targetStep = 2 } = {}) {
        App.mediaEngine.stopPlayback?.({ resetToZero: true });
        App.mediaEngine.setScenes?.([], '');
        clearAllFlowSlots();
        setCurrentPostBg(null, '');
        currentHooks = [];
        currentSlides = [];
        currentSlideIdx = 0;
        renderHooksBox();

        currentProjectId = payload.id || `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        if (payload.title) currentTitle = payload.title;
        if (payload.headline) currentHeadline = payload.headline;
        else currentHeadline = currentTitle;
        currentSubheadline = payload.subheadline ?? payload.cta ?? '';
        if (payload.badgeText) currentBadgeText = payload.badgeText;
        currentPostText = payload.postText ?? payload.body ?? '';
        if (payload.hashtags) currentHashtags = payload.hashtags;
        if (payload.format && CONTENT_FORMATS[payload.format]) {
            applyContentFormat(payload.format);
        } else if (payload.aspectRatio) {
            applyAspectRatioAndStage(payload.aspectRatio, { redraw: false });
        }
        const vsEl = document.getElementById('st-visual-style');
        if (vsEl && payload.visualStyle) vsEl.value = payload.visualStyle;
        const ttsEl = document.getElementById('st-tts-engine');
        if (ttsEl && payload.ttsEngine) ttsEl.value = payload.ttsEngine;

        if (Array.isArray(payload.scenes) && payload.scenes.length > 0) {
            sceneRows = payload.scenes.map((item, idx) => {
                const isObj = item && typeof item === 'object';
                const t = isObj ? String(item.text || '').trim() : String(item || '').trim();
                const inferredRole = /\[Mèo\]/i.test(t) ? 'cat' : /\[Nam\]/i.test(t) ? 'male' : /\[Nữ\]/i.test(t) ? 'female' : 'narrator';
                return {
                    text: t,
                    voiceRole: (isObj && item.voiceRole) || inferredRole,
                    keyframePrompt: (isObj && item.keyframePrompt) || payload.keyframePrompts?.[idx] || '',
                    visualPrompt: (isObj && item.visualPrompt) || payload.visualPrompts?.[idx] || '',
                    duration: (isObj && Number(item.duration)) || 5.0
                };
            });
            renderSceneRowsDOM();
            renderVisualMediaSlots();
            renderTimelineSceneChips();
            restoreSlotAssetsForProject(currentProjectId, sceneRows.length).then((cnt) => {
                if (cnt > 0) {
                    App.toast.show(`Đã khôi phục ${cnt} file media/giọng đã nạp từ bộ nhớ máy!`, 'info');
                }
            });
        }
        const titleEl = document.getElementById('st-title-input');
        if (titleEl) titleEl.value = currentTitle;
        const topicEl = document.getElementById('st-topic-input');
        if (topicEl && currentTitle) topicEl.value = currentTitle;
        const headEl = document.getElementById('st-headline-input');
        if (headEl) headEl.value = currentHeadline;
        const subEl = document.getElementById('st-subheadline-input');
        if (subEl) subEl.value = currentSubheadline;
        const postEl = document.getElementById('st-post-text-input');
        if (postEl) postEl.value = currentPostText;
        const capEl = document.getElementById('st-social-caption');
        if (capEl) capEl.value = [currentPostText, currentHashtags].filter(Boolean).join('\n\n');

        if (!skipPersist) persistActiveDraft();
        setStep(targetStep, { scroll: targetStep !== 1 });
        redrawStagePreview();
        App.spaRouter?.navigate?.('studio');
    }

    function ensureBuiltScenesReady() {
        const existing = App.mediaEngine.getScenes?.() || [];
        return existing.length > 0;
    }

    function init() {
        if (initialized) return;
        initialized = true;

        const canvas = document.getElementById('st-canvas');
        const timerBadge = document.getElementById('st-timer-badge');
        const scrubber = document.getElementById('st-scrubber');

        App.mediaEngine.bindCanvasElements(canvas, timerBadge, {
            onStateChange: (st) => {
                const ico = document.getElementById('st-play-icon');
                if (ico) ico.className = st.isPlaying ? 'fa-solid fa-pause text-xs' : 'fa-solid fa-play ml-0.5 text-xs';
            },
            onProgressUpdate: (elapsed, total) => {
                if (scrubber && !scrubberSeeking && total > 0) {
                    scrubber.max = String(total);
                    scrubber.value = String(elapsed);
                }
            }
        });

        // Hydrate default Brand Bible
        const bibleEl = document.getElementById('st-brand-bible');
        if (bibleEl && !bibleEl.value) {
            bibleEl.value = App.brandKit?.getCharacterBible?.() || '';
        }
        const titleEl = document.getElementById('st-title-input');
        if (titleEl) titleEl.value = currentTitle;
        const headEl = document.getElementById('st-headline-input');
        if (headEl) headEl.value = currentHeadline;
        const subEl = document.getElementById('st-subheadline-input');
        if (subEl) subEl.value = currentSubheadline;
        const capEl = document.getElementById('st-social-caption');
        if (capEl) capEl.value = currentHashtags;

        renderPersonaSelector();
        renderLifeTopicChips();
        renderSceneRowsDOM();
        renderVisualMediaSlots();
        renderTimelineSceneChips();
        applyContentFormat(currentFormat);
        const providerSel = document.getElementById('st-ai-provider');
        if (providerSel) providerSel.value = App.store.getState().aiProvider || 'auto';
        setStep(1, { scroll: false });

        // Restore active weekly draft + uploaded IndexedDB clips/audio if present on reload
        const savedDraft = App.utils?.safeStorage?.get?.(DRAFT_STORAGE_KEY, null);
        if (savedDraft && (savedDraft.title || (Array.isArray(savedDraft.scenes) && savedDraft.scenes.length > 0))) {
            openPayloadFromStore(savedDraft, { skipPersist: true, targetStep: 1 });
        }

        App.brandKit?.subscribe?.((prof) => {
            renderPersonaSelector();
            const bEl = document.getElementById('st-brand-bible');
            if (bEl) bEl.value = App.brandKit?.getCharacterBible?.() || '';
            const vsEl = document.getElementById('st-visual-style');
            if (vsEl && prof?.preferredVisualStyle) vsEl.value = prof.preferredVisualStyle;
        });

        document.getElementById('st-persona-select')?.addEventListener('change', (e) => {
            if (App.brandKit?.setActiveProfile?.(e.target.value)) {
                const prof = App.brandKit.getActiveProfile();
                const bEl = document.getElementById('st-brand-bible');
                if (bEl) bEl.value = App.brandKit.getCharacterBible() || '';
                const vsEl = document.getElementById('st-visual-style');
                if (vsEl && prof?.preferredVisualStyle) vsEl.value = prof.preferredVisualStyle;
                redrawStagePreview();
                App.toast.show(`Đã chọn phong cách kênh: ${prof?.channelName}`);
            }
        });

        document.getElementById('btn-st-trends')?.addEventListener('click', () => handleFetchTrends(null));
        document.getElementById('btn-st-series')?.addEventListener('click', handleGenerateSeries);
        document.getElementById('st-trends-box')?.addEventListener('click', (e) => {
            if (e.target.closest('[data-trend-ext-link]')) {
                e.stopPropagation();
                return;
            }
            if (e.target.id === 'btn-st-close-trends') {
                document.getElementById('st-trends-box')?.classList.add('hidden');
                return;
            }
            if (e.target.id === 'btn-st-more-trends') {
                handleFetchTrends(lastTrendDomain);
                return;
            }
            const pick = e.target.closest('[data-pick-trend]');
            const box = document.getElementById('st-trends-box');
            const item = pick && box?._trendItems ? box._trendItems[Number(pick.dataset.pickTrend)] : null;
            if (!item) return;
            const topicEl = document.getElementById('st-topic-input');
            if (topicEl) topicEl.value = item.title;
            if (Array.isArray(item.scenes) && item.scenes.length >= 2) {
                openPayloadFromStore({
                    title: item.title,
                    headline: item.title,
                    body: item.factSummary || '',
                    scenes: item.scenes,
                    hashtags: item.hashtags || '',
                    format: currentFormat
                });
                App.toast.show(`Đã nạp ý tưởng & kịch bản "${item.title}" vào Xưởng!`);
            } else {
                currentTitle = item.title;
                currentHeadline = item.title;
                const titleIn = document.getElementById('st-title-input');
                if (titleIn) titleIn.value = item.title;
                const headIn = document.getElementById('st-headline-input');
                if (headIn) headIn.value = item.title;
                App.toast.show(`Đã chọn tin "${item.title}". Bấm "AI Viết Trọn Gói" hoặc "Prompt ChatGPT Free"!`);
            }
            box.classList.add('hidden');
        });

        document.getElementById('st-hooks-box')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-pick-hook]');
            if (!btn) return;
            const hookText = currentHooks[Number(btn.dataset.pickHook)];
            if (!hookText) return;
            if (isVideoFormat() && sceneRows[0]) {
                sceneRows[0].text = hookText;
                renderSceneRowsDOM();
                renderTimelineSceneChips();
            } else {
                currentHeadline = hookText;
                const headIn = document.getElementById('st-headline-input');
                if (headIn) headIn.value = hookText;
                if (isCarouselFormat() && currentSlides[0]) {
                    currentSlides[0].headline = hookText;
                }
                redrawStagePreview();
            }
            App.toast.show('Đã áp dụng Hook A/B mới!');
        });

        // Stepper tabs + Prev/Next navigation buttons inside panes
        document.getElementById('spa-view-studio')?.addEventListener('click', (e) => {
            const tabBtn = e.target.closest('[data-studio-step-btn]');
            if (tabBtn) {
                setStep(Number(tabBtn.dataset.studioStepBtn));
                return;
            }
            const gotoBtn = e.target.closest('[data-step-goto]');
            if (gotoBtn) {
                setStep(Number(gotoBtn.dataset.stepGoto));
            }
        });

        // Pillar selection -> also immediately dump fresh live ideas for that pillar
        document.getElementById('st-pillar-group')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-pillar]');
            if (!btn) return;
            currentPillar = btn.dataset.pillar;
            document.querySelectorAll('#st-pillar-group [data-pillar]').forEach((b) => {
                const act = b.dataset.pillar === currentPillar;
                b.className = act
                    ? 'h-8 px-3 rounded-full bg-[#1c1917] dark:bg-[#facc15] text-[#facc15] dark:text-[#1c1917] border border-[#1c1917] text-xs font-extrabold cursor-pointer'
                    : 'h-8 px-3 rounded-full bg-[#fdf6e9] dark:bg-[#28221d] border border-[#d6c6ac] dark:border-white/20 text-xs font-bold text-[#1c1917] dark:text-[#f5e6d3] cursor-pointer';
            });
            const domains = App.CONFIG?.LIFE_TOPIC_DOMAINS || [];
            const matched = domains.find((d) => d.pillar === currentPillar && d.id !== 'any') || domains[0];
            if (matched) {
                activeTopicDomainId = matched.id;
                renderLifeTopicChips();
                const toneEl = document.getElementById('st-tone');
                if (toneEl && matched.defaultTone) toneEl.value = matched.defaultTone;
                handleFetchTrends(matched);
            }
        });

        // Quick life-topic chips -> immediately dump live, newest, non-repeating ideas for that domain!
        document.getElementById('st-topic-chips')?.addEventListener('click', (e) => {
            const chip = e.target.closest('[data-topic-domain-id]');
            if (!chip) return;
            const domainId = chip.dataset.topicDomainId;
            const domains = App.CONFIG?.LIFE_TOPIC_DOMAINS || [];
            const domain = domains.find((d) => d.id === domainId);
            if (!domain) return;
            activeTopicDomainId = domain.id;
            renderLifeTopicChips();
            if (domain.pillar) {
                currentPillar = domain.pillar;
                document.querySelectorAll('#st-pillar-group [data-pillar]').forEach((b) => {
                    const act = b.dataset.pillar === currentPillar;
                    b.className = act
                        ? 'h-8 px-3 rounded-full bg-[#1c1917] dark:bg-[#facc15] text-[#facc15] dark:text-[#1c1917] border border-[#1c1917] text-xs font-extrabold cursor-pointer'
                        : 'h-8 px-3 rounded-full bg-[#fdf6e9] dark:bg-[#28221d] border border-[#d6c6ac] dark:border-white/20 text-xs font-bold text-[#1c1917] dark:text-[#f5e6d3] cursor-pointer';
                });
            }
            const toneEl = document.getElementById('st-tone');
            if (toneEl && domain.defaultTone) toneEl.value = domain.defaultTone;
            handleFetchTrends(domain);
        });

        // Content Format Switcher
        document.getElementById('st-format-grid')?.addEventListener('click', (e) => {
            const card = e.target.closest('[data-format-card]');
            if (card) applyContentFormat(card.dataset.formatCard);
        });

        document.getElementById('st-ai-provider')?.addEventListener('change', (e) => {
            const val = e.target.value || 'auto';
            App.store.setAiProvider(val);
            const labels = {
                auto: 'Tự động (Ưu tiên Gemini, trống/hết thì dùng GPT)',
                gemini: 'Google Gemini API',
                openai: 'OpenAI GPT API'
            };
            App.toast.show(`Nguồn AI viết kịch bản: ${labels[val] || val}`);
        });

        document.getElementById('btn-st-gen-pack')?.addEventListener('click', handleGenerateUnifiedPack);

        document.getElementById('btn-st-open-chatgpt')?.addEventListener('click', async () => {
            const topicEl = document.getElementById('st-topic-input');
            const topic = topicEl?.value.trim() || currentTitle;
            if (!topic) {
                App.toast.show('Hãy nhập chủ đề hoặc ý tưởng ở Mục 1 trước khi mở ChatGPT Free nhé!', 'warning');
                topicEl?.focus();
                return;
            }
            const fmt = getFormatMeta();
            const durSpec = getEffectiveDurationSpec();
            const tone = document.getElementById('st-tone')?.value || 'comedy-45s';
            const durationTarget = isVideoFormat() ? `${durSpec.recommendedSec}s` : '0s';
            const bible = document.getElementById('st-brand-bible')?.value.trim() || App.brandKit?.getCharacterBible?.() || '';
            const fullPrompt = App.geminiApi.buildChatGptPromptText({
                topic,
                pillar: currentPillar,
                format: currentFormat,
                tone,
                aspectRatio: currentAspectRatio,
                durationTarget,
                sceneCount: durSpec.sceneCount,
                consistencyBible: bible
            });
            await copyToClipboard(fullPrompt);

            // Keep URL query safely below ~4.8KB HTTP/Cloudflare limit so ChatGPT ?q= auto-fills & runs reliably
            let urlPrompt = fullPrompt;
            if (encodeURIComponent(urlPrompt).length > 4500) {
                const count = durSpec.sceneCount || fmt.defaultScenes || 5;
                const bodyTask = isTextOnlyFormat()
                    ? 'Tạo bài viết Status/Threads chạm tim đen & hút comment (scenes: [], visualPrompts: []).'
                    : !isVideoFormat()
                        ? 'Tạo ảnh Card viral (scenes: [], visualPrompts: đúng 1 prompt ảnh tiếng Việt + bài viết postText cuốn hút).'
                        : `Viết đúng ${count} cảnh thoại tiếng Việt (~${Math.round(((durSpec.recommendedSec || 45) * 2.6) / count)} từ/cảnh để đủ ${durSpec.recommendedSec || 45}s; Cảnh 1 chào/Hook, cảnh cuối CTA Follow + tạm biệt), và đúng ${count} visualPrompts tiếng Việt (1080p, không chữ trên ảnh).`;
                urlPrompt = `Bạn là biên kịch kênh "Chuyện Gì Cũng Kể" (Cười một chút, đời dễ thở hơn!).\nChủ đề: "${topic}" | Trụ cột: ${currentPillar} | Định dạng: ${fmt.label} (${currentAspectRatio}${durationTarget && durationTarget !== '0s' ? ', ~' + durationTarget : ''}).\n${bible && !isTextOnlyFormat() ? `Nhân vật nhất quán (tiếng Anh): "${bible.slice(0, 220)}"\n` : ''}${bodyTask}\nCHỈ TRẢ VỀ DUY NHẤT 1 KHỐI CODE JSON HỢP LỆ có các trường: title, headline, subheadline, badgeText, scenes, visualPrompts, postText, hashtags.`;
            }
            const chatGptUrl = `https://chatgpt.com/?q=${encodeURIComponent(urlPrompt)}`;

            const box = document.getElementById('st-paste-script-box');
            if (box) box.classList.remove('hidden');
            setStep(2, { scroll: false });
            if (typeof window.open === 'function') {
                window.open(chatGptUrl, '_blank', 'noopener,noreferrer');
            }
            App.toast.show('Đã mở ChatGPT Free với prompt điền sẵn (và đã copy dự phòng vào clipboard)! Nhận JSON xong bạn dán vào ô Mục 2 nhé.', 'info', { duration: 6500 });
        });

        // Step 2: Keyed input mutation (NO innerHTML re-render while typing!)
        const debouncedPostRedraw = debounce(() => redrawStagePreview(), 250);
        const debouncedMeterUpdate = debounce(() => updateDurationMeterUI(), 250);

        document.getElementById('st-title-input')?.addEventListener('input', (e) => {
            currentTitle = e.target.value;
            debouncedPostRedraw();
            debouncedPersistDraft();
        });
        document.getElementById('st-headline-input')?.addEventListener('input', (e) => {
            currentHeadline = e.target.value;
            if (isCarouselFormat() && currentSlides[currentSlideIdx]) {
                currentSlides[currentSlideIdx].headline = currentHeadline;
            }
            debouncedPostRedraw();
            debouncedPersistDraft();
        });
        document.getElementById('st-subheadline-input')?.addEventListener('input', (e) => {
            currentSubheadline = e.target.value;
            if (isCarouselFormat() && currentSlides[currentSlideIdx]) {
                currentSlides[currentSlideIdx].subheadline = currentSubheadline;
            }
            debouncedPostRedraw();
            debouncedPersistDraft();
        });
        document.getElementById('st-post-text-input')?.addEventListener('input', (e) => {
            currentPostText = e.target.value;
            if (isCarouselFormat() && currentSlides[currentSlideIdx]) {
                currentSlides[currentSlideIdx].body = currentPostText;
                debouncedPostRedraw();
            }
            debouncedMeterUpdate();
            debouncedPersistDraft();
        });

        document.getElementById('st-scenes-list')?.addEventListener('input', (e) => {
            const ta = e.target.closest('textarea[data-scene-text]');
            if (!ta) return;
            const idx = Number(ta.dataset.sceneText);
            if (sceneRows[idx]) sceneRows[idx].text = ta.value;
            debouncedMeterUpdate();
            debouncedPersistDraft();
        });
        document.getElementById('st-scenes-list')?.addEventListener('change', (e) => {
            const sel = e.target.closest('select[data-scene-role]');
            if (!sel) return;
            const idx = Number(sel.dataset.sceneRole);
            if (sceneRows[idx]) sceneRows[idx].voiceRole = sel.value;
            debouncedPersistDraft();
        });
        document.getElementById('st-scenes-list')?.addEventListener('click', (e) => {
            const rm = e.target.closest('button[data-remove-scene]');
            if (!rm || rm.disabled) return;
            const idx = Number(rm.dataset.removeScene);
            if (!Number.isInteger(idx) || idx < 0 || idx >= sceneRows.length) return;
            revokeSlotMediaUrl(flowSlots[idx]);
            sceneRows.splice(idx, 1);
            flowSlots.splice(idx, 1);
            renderSceneRowsDOM();
            renderVisualMediaSlots();
            renderTimelineSceneChips();
            redrawStagePreview();
            persistActiveDraft();
        });
        document.getElementById('btn-st-open-paste')?.addEventListener('click', () => {
            const box = document.getElementById('st-paste-script-box');
            if (box) {
                box.classList.toggle('hidden');
                if (!box.classList.contains('hidden')) {
                    document.getElementById('st-paste-script-textarea')?.focus();
                }
            }
        });
        document.getElementById('btn-st-close-paste')?.addEventListener('click', () => {
            document.getElementById('st-paste-script-box')?.classList.add('hidden');
        });
        document.getElementById('btn-st-apply-paste')?.addEventListener('click', () => {
            const ta = document.getElementById('st-paste-script-textarea');
            const parsed = parseBulkScriptText(ta?.value || '');
            if (!parsed || parsed.empty) {
                App.toast.show('Hãy dán nội dung kịch bản từ ChatGPT Free vào ô trước nhé!', 'warning');
                return;
            }
            if (parsed.lines.length === 0 && !parsed.hasStructuredFields) {
                App.toast.show('Không tách được cảnh nào từ nội dung vừa dán — hãy kiểm tra lại JSON hoặc mỗi dòng 1 câu thoại.', 'warning');
                return;
            }
            currentProjectId = `proj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
            if (parsed.title) {
                currentTitle = parsed.title;
                const titleIn = document.getElementById('st-title-input');
                if (titleIn) titleIn.value = currentTitle;
            }
            if (parsed.headline || parsed.title) {
                currentHeadline = parsed.headline || parsed.title;
                const headIn = document.getElementById('st-headline-input');
                if (headIn) headIn.value = currentHeadline;
            }
            if (parsed.subheadline) {
                currentSubheadline = parsed.subheadline;
                const subIn = document.getElementById('st-subheadline-input');
                if (subIn) subIn.value = currentSubheadline;
            }
            if (parsed.badgeText) currentBadgeText = parsed.badgeText;
            if (parsed.postText) {
                currentPostText = parsed.postText;
                const postEl = document.getElementById('st-post-text-input');
                if (postEl) postEl.value = currentPostText;
            }
            if (parsed.hashtags) {
                currentHashtags = parsed.hashtags;
            }
            const capEl = document.getElementById('st-social-caption');
            if (capEl && (parsed.postText || parsed.hashtags)) {
                capEl.value = [currentPostText, currentHashtags].filter(Boolean).join('\n\n');
            }

            if (parsed.lines.length > 0) {
                clearAllFlowSlots();
                sceneRows = parsed.lines.slice(0, MAX_SCENES).map((line, i) => {
                    const m = line.match(/^\[([^\]]+)\]/);
                    let voiceRole = 'narrator';
                    if (m && /mèo/i.test(m[1])) voiceRole = 'cat';
                    else if (m && /nam/i.test(m[1])) voiceRole = 'male';
                    else if (m && /nữ/i.test(m[1])) voiceRole = 'female';
                    return {
                        text: line,
                        voiceRole,
                        keyframePrompt: '',
                        visualPrompt: parsed.visualPrompts?.[i] || '',
                        duration: 5.0
                    };
                });
                flowSlots = new Array(sceneRows.length).fill(null).map(() => ({}));
            } else if (parsed.visualPrompts?.[0]) {
                if (!sceneRows[0]) sceneRows[0] = { text: currentHeadline, voiceRole: 'cat', keyframePrompt: '', visualPrompt: '', duration: 5.0 };
                sceneRows[0].visualPrompt = parsed.visualPrompts[0];
            }

            renderSceneRowsDOM();
            renderVisualMediaSlots();
            renderTimelineSceneChips();
            updateDurationMeterUI();
            redrawStagePreview();
            persistActiveDraft();
            document.getElementById('st-paste-script-box')?.classList.add('hidden');
            const summaryMsg = parsed.lines.length > 0
                ? `Đã nạp ${sceneRows.length} cảnh${parsed.visualPrompts?.filter(Boolean).length ? ' + Prompt Google Flow' : ''} từ ChatGPT!`
                : 'Đã nạp nội dung bài viết / Post Card từ ChatGPT JSON!';
            App.toast.show(summaryMsg);
        });
        document.getElementById('btn-st-add-scene')?.addEventListener('click', () => {
            if (sceneRows.length >= MAX_SCENES) return App.toast.show(`Tối đa ${MAX_SCENES} cảnh.`, 'warning');
            sceneRows.push({ text: '', voiceRole: 'cat', keyframePrompt: '', visualPrompt: '', duration: 5.0 });
            flowSlots.push({});
            renderSceneRowsDOM();
            renderVisualMediaSlots();
            renderTimelineSceneChips();
            persistActiveDraft();
        });
        document.getElementById('btn-st-safety-check')?.addEventListener('click', async () => {
            const texts = sceneRows.map((r) => r.text).filter(Boolean);
            const rawCombined = `${texts.join(' ')} ${currentPostText}`.trim();
            const localReport = App.geminiApi.quickLocalPolicyScan?.(rawCombined);
            const hasAuth = Boolean(App.geminiApi?.hasGeminiAuth?.() || App.store.getState().apiKey?.trim() || App.store.getState().proxyUrl?.trim() || App.store.getState().openaiKey?.trim());
            const box = document.getElementById('st-audit-box');
            if (!hasAuth || texts.length === 0) {
                if (localReport?.flags?.length) {
                    App.toast.show(`Cảnh báo từ khóa nhạy cảm: ${localReport.flags.join(', ')}`, 'warning', { duration: 5000 });
                } else {
                    App.toast.show('Kiểm tra nhanh: Nội dung sạch, an toàn chính sách TikTok / FB / YouTube!');
                }
                return;
            }
            const btn = document.getElementById('btn-st-safety-check');
            const prev = btn ? btn.innerHTML : '';
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang kiểm chứng...';
            }
            try {
                const audit = await App.geminiApi.auditScriptPolicyAndFacts({ title: currentTitle, scenes: texts });
                if (box) {
                    box.classList.remove('hidden');
                    box.innerHTML = `
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            <span class="text-xs font-black text-[#1c1917] dark:text-[#fde047]">🛡️ Điểm an toàn: ${audit.score}/100 (${escapeHtml(audit.status.toUpperCase())})</span>
                            <div class="flex items-center gap-2">
                                <button type="button" id="btn-st-apply-audit" class="h-7 px-2.5 rounded-lg xood-btn-primary text-[11px] font-black cursor-pointer">✨ Áp dụng bản sửa an toàn</button>
                                <button type="button" id="btn-st-close-audit" class="text-[11px] font-bold text-[#57534e] cursor-pointer">Đóng</button>
                            </div>
                        </div>
                        <p class="text-[11px] font-semibold text-[#1c1917] dark:text-[#fffdf8]">${escapeHtml(audit.summary)}</p>
                        ${audit.flags?.length ? `<ul class="list-disc pl-4 text-[11px] text-rose-700 dark:text-rose-300">${audit.flags.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>` : ''}
                        ${audit.factCheckNotes?.length ? `<ul class="list-disc pl-4 text-[11px] text-[#57534e] dark:text-[#d6c6ac]">${audit.factCheckNotes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>` : ''}`;
                    box._improvedScenes = audit.improvedScenes;
                }
            } catch (err) {
                App.toast.show(err.message || 'Không kiểm duyệt AI được lúc này.', 'warning');
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = prev;
                }
            }
        });
        document.getElementById('st-audit-box')?.addEventListener('click', (e) => {
            const box = document.getElementById('st-audit-box');
            if (e.target.id === 'btn-st-close-audit') {
                box?.classList.add('hidden');
                return;
            }
            if (e.target.id === 'btn-st-apply-audit' && Array.isArray(box?._improvedScenes)) {
                box._improvedScenes.forEach((txt, idx) => {
                    if (sceneRows[idx] && txt) sceneRows[idx].text = txt;
                });
                renderSceneRowsDOM();
                renderTimelineSceneChips();
                persistActiveDraft();
                box.classList.add('hidden');
                App.toast.show('Đã áp dụng kịch bản an toàn chính sách & chuẩn fact-check!');
            }
        });

        // Step 3 Visual controls
        document.getElementById('btn-st-gen-flow')?.addEventListener('click', handleGenerateFlowPrompts);
        document.getElementById('btn-st-gen-post-img')?.addEventListener('click', handleGeneratePostCardImage);
        document.getElementById('btn-st-gen-carousel-imgs')?.addEventListener('click', handleGenerateCarouselImages);
        document.getElementById('btn-st-gen-omni')?.addEventListener('click', handleGenerateOmniClips);
        document.getElementById('btn-st-gen-lyria')?.addEventListener('click', handleGenerateLyriaBgm);

        const switchCarouselSlide = (delta) => {
            if (!isCarouselFormat() || currentSlides.length === 0) return;
            currentSlideIdx = (currentSlideIdx + delta + currentSlides.length) % currentSlides.length;
            const sl = currentSlides[currentSlideIdx];
            if (sl) {
                currentHeadline = sl.headline || '';
                currentSubheadline = sl.subheadline || '';
                currentPostText = sl.body || '';
                const headIn = document.getElementById('st-headline-input');
                if (headIn) headIn.value = currentHeadline;
                const subIn = document.getElementById('st-subheadline-input');
                if (subIn) subIn.value = currentSubheadline;
                const postIn = document.getElementById('st-post-text-input');
                if (postIn) postIn.value = currentPostText;
            }
            redrawStagePreview();
        };
        document.getElementById('btn-st-slide-prev')?.addEventListener('click', () => switchCarouselSlide(-1));
        document.getElementById('btn-st-slide-next')?.addEventListener('click', () => switchCarouselSlide(1));

        document.getElementById('st-upload-post-bg')?.addEventListener('change', async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const url = URL.createObjectURL(f);
            try {
                const img = await App.mediaEngine.loadImageFromUrl(url);
                if (isCarouselFormat() && currentSlides[currentSlideIdx]) {
                    currentSlides[currentSlideIdx].bgImg = img;
                }
                setCurrentPostBg(img, url);
                redrawStagePreview();
                App.toast.show(`Đã nạp ảnh nền "${f.name}"!`);
            } catch (_) {
                URL.revokeObjectURL(url);
                App.toast.show('Không đọc được ảnh này.', 'error');
            }
        });
        document.getElementById('st-visual-slots-list')?.addEventListener('input', (e) => {
            const kfTa = e.target.closest('textarea[data-keyframe-prompt-idx]');
            if (kfTa) {
                const idx = Number(kfTa.dataset.keyframePromptIdx);
                if (sceneRows[idx]) sceneRows[idx].keyframePrompt = kfTa.value;
                debouncedPersistDraft();
                return;
            }
            const ta = e.target.closest('textarea[data-flow-prompt-idx]');
            if (!ta) return;
            const idx = Number(ta.dataset.flowPromptIdx);
            if (sceneRows[idx]) sceneRows[idx].visualPrompt = ta.value;
            debouncedPersistDraft();
        });
        document.getElementById('st-visual-slots-list')?.addEventListener('click', async (e) => {
            const cpKf = e.target.closest('button[data-slot-copy-keyframe]');
            if (cpKf) {
                const idx = Number(cpKf.dataset.slotCopyKeyframe);
                const kfPrompt = buildVietnameseKeyframePrompt(sceneRows[idx], idx);
                if (sceneRows[idx] && !sceneRows[idx].keyframePrompt) {
                    sceneRows[idx].keyframePrompt = kfPrompt;
                    renderVisualMediaSlots();
                    persistActiveDraft();
                }
                await copyToClipboard(kfPrompt);
                App.toast.show(`Đã copy Prompt Ảnh Gốc (Nano Banana) Cảnh ${idx + 1}!`);
                return;
            }
            const cp = e.target.closest('button[data-slot-copy]');
            if (cp) {
                const idx = Number(cp.dataset.slotCopy);
                const viPrompt = buildVietnameseFlowPrompt(sceneRows[idx], idx);
                if (sceneRows[idx] && (!sceneRows[idx].visualPrompt || !hasVietnameseText(sceneRows[idx].visualPrompt))) {
                    sceneRows[idx].visualPrompt = viPrompt;
                    renderVisualMediaSlots();
                    persistActiveDraft();
                }
                await copyToClipboard(viPrompt);
                App.toast.show(`Đã copy Prompt Motion (Image-to-Video) Cảnh ${idx + 1}!`);
                return;
            }
            const clr = e.target.closest('button[data-slot-clear]');
            if (clr) {
                const idx = Number(clr.dataset.slotClear);
                revokeSlotMediaUrl(flowSlots[idx]);
                flowSlots[idx] = { ...(flowSlots[idx] || {}), imageObj: null, videoEl: null, url: '' };
                removeSlotAssetFromIdb('media', idx);
                renderVisualMediaSlots();
                return;
            }
            const clrAud = e.target.closest('button[data-slot-clear-audio]');
            if (clrAud) {
                const idx = Number(clrAud.dataset.slotClearAudio);
                flowSlots[idx] = { ...(flowSlots[idx] || {}), audioBuffer: null, audioName: '' };
                removeSlotAssetFromIdb('audio', idx);
                renderVisualMediaSlots();
            }
        });
        document.getElementById('st-visual-slots-list')?.addEventListener('change', async (e) => {
            const audInput = e.target.closest('input[data-slot-audio]');
            if (audInput && audInput.files?.[0]) {
                const idx = Number(audInput.dataset.slotAudio);
                try {
                    const ctxA = App.mediaEngine.unlockAudioSync({ skipHtmlAudio: true });
                    await loadAudioFileIntoSlot(audInput.files[0], idx, ctxA);
                    renderVisualMediaSlots();
                    App.toast.show(`Đã gắn file giọng cho Cảnh ${idx + 1}!`);
                } catch (_) {
                    App.toast.show('Không đọc được file âm thanh này.', 'error');
                }
                return;
            }
            const input = e.target.closest('input[data-slot-upload]');
            if (!input || !input.files?.[0]) return;
            const idx = Number(input.dataset.slotUpload);
            try {
                await loadVisualFileIntoSlot(input.files[0], idx);
                renderVisualMediaSlots();
                App.toast.show(`Đã gắn media cho Cảnh ${idx + 1}!`);
            } catch (_) {
                App.toast.show('Không đọc được file media này.', 'error');
            }
        });

        // Batch Flow Media Upload & Batch Voicebox Audio Upload + Voicebox Profile Sync
        document.getElementById('st-upload-batch-flow')?.addEventListener('change', async (e) => {
            const files = Array.from(e.target.files || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
            if (files.length === 0) return;
            if (sceneRows.length === 0) {
                files.forEach((_, idx) => sceneRows.push({ text: `Cảnh ${idx + 1}`, voiceRole: 'cat', keyframePrompt: '', visualPrompt: '', duration: 5.0 }));
                renderSceneRowsDOM();
            }
            let loaded = 0;
            const limit = Math.min(files.length, sceneRows.length);
            for (let i = 0; i < limit; i++) {
                try {
                    await loadVisualFileIntoSlot(files[i], i);
                    loaded++;
                } catch (_) {}
            }
            e.target.value = '';
            document.getElementById('st-flow-2options-box')?.classList.add('hidden');
            renderVisualMediaSlots();
            const adv = document.getElementById('st-advanced-visual-details');
            if (adv) adv.open = true;
            App.toast.show(`Đã nạp & lưu ${loaded}/${files.length} clip/ảnh từ Google Flow vào Cảnh 1–${loaded}!`);
        });

        document.getElementById('st-visual-style')?.addEventListener('change', (e) => {
            if (e.target.value !== 'google-flow') {
                document.getElementById('st-flow-2options-box')?.classList.add('hidden');
            }
            debouncedPersistDraft();
        });
        document.getElementById('btn-st-opt-open-flow')?.addEventListener('click', async () => {
            if (sceneRows.length === 0) {
                App.toast.show('Hãy tạo hoặc nhập kịch bản ở Mục 2 trước để lấy Prompt tiếng Việt!', 'warning');
                return;
            }
            const adv = document.getElementById('st-advanced-visual-details');
            if (adv) adv.open = true;
            let updatedAny = false;
            const promptsText = sceneRows
                .map((r, i) => {
                    const kfPrompt = buildVietnameseKeyframePrompt(r, i);
                    const viPrompt = buildVietnameseFlowPrompt(r, i);
                    if (!r.keyframePrompt) {
                        r.keyframePrompt = kfPrompt;
                        updatedAny = true;
                    }
                    if (!r.visualPrompt || !hasVietnameseText(r.visualPrompt)) {
                        r.visualPrompt = viPrompt;
                        updatedAny = true;
                    }
                    return `Cảnh ${i + 1}:\n- Ảnh gốc (Nano Banana): ${kfPrompt}\n- Chuyển động (Veo I2V): ${viPrompt}`;
                })
                .filter(Boolean)
                .join('\n\n');
            if (updatedAny) {
                renderVisualMediaSlots();
                persistActiveDraft();
            }
            if (promptsText) await copyToClipboard(promptsText);
            if (typeof window.open === 'function') {
                window.open('https://labs.google/fx/tools/flow', '_blank', 'noopener,noreferrer');
            }
            App.toast.show('Đã copy Prompt Ảnh Gốc + Motion Google Flow ($0) và mở tab mới! Tạo clip xong quay lại nạp vào từng cảnh (được tự lưu trên máy).', 'info', { duration: 6500 });
        });
        document.getElementById('btn-st-opt-switch-2d')?.addEventListener('click', () => {
            const vsSel = document.getElementById('st-visual-style');
            if (vsSel) vsSel.value = 'explainer-pro';
            document.getElementById('st-flow-2options-box')?.classList.add('hidden');
            persistActiveDraft();
            handleBuildVideo();
        });

        document.getElementById('st-upload-batch-audio')?.addEventListener('change', async (e) => {
            const files = Array.from(e.target.files || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
            if (files.length === 0) return;
            if (sceneRows.length === 0) {
                App.toast.show('Hãy dán hoặc tạo kịch bản ở Mục 2 trước khi tải hàng loạt giọng!', 'warning');
                e.target.value = '';
                return;
            }
            const ctxA = App.mediaEngine.unlockAudioSync({ skipHtmlAudio: true });
            let loaded = 0;
            const limit = Math.min(files.length, sceneRows.length);
            for (let i = 0; i < limit; i++) {
                try {
                    await loadAudioFileIntoSlot(files[i], i, ctxA);
                    loaded++;
                } catch (_) {}
            }
            e.target.value = '';
            renderVisualMediaSlots();
            const adv = document.getElementById('st-advanced-visual-details');
            if (adv) adv.open = true;
            App.toast.show(`Đã gắn ${loaded} file giọng Voicebox vào Cảnh 1–${loaded}!`);
        });

        const getBridgeTarget = () => {
            const bridgeUrl = String(App.store?.getState?.().studioBridgeUrl || '').trim().replace(/\/+$/, '');
            const isLocalHttp = /^https?:$/i.test(window.location.protocol) && ['127.0.0.1', 'localhost'].includes(window.location.hostname);
            const headers = App.store?.getStudioBridgeHeaders ? App.store.getStudioBridgeHeaders() : {};
            return {
                active: isLocalHttp || Boolean(bridgeUrl),
                base: bridgeUrl,
                headers
            };
        };

        document.getElementById('btn-st-sync-local-renders')?.addEventListener('click', async () => {
            const btn = document.getElementById('btn-st-sync-local-renders');
            if (!btn || btn.disabled) return;
            const bridge = getBridgeTarget();
            if (!bridge.active) {
                App.toast.show('Trên Mobile: nhập Remote Bridge URL + PIN (Cloudflare Tunnel từ Mac) trong tab "Brand Kit & Key", hoặc dùng giọng "Tiếng Việt Local $0" trực tiếp trên Vercel!', 'info', { duration: 7000 });
                return;
            }
            btn.disabled = true;
            const prev = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang đồng bộ...</span>';
            try {
                if (sceneRows.length > 0) {
                    await fetch(`${bridge.base}/api/local/explainer-brief`, {
                        method: 'POST',
                        headers: { ...bridge.headers, 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            title: currentTitle || 'Explainer Video',
                            aspectRatio: currentAspectRatio,
                            style: document.getElementById('st-visual-style')?.value || 'explainer-pro',
                            scenes: sceneRows.map((r) => r.text)
                        })
                    }).catch((briefErr) => console.debug('Could not write local explainer brief:', briefErr));
                }
                const [statusRes, rendersRes] = await Promise.all([
                    fetch(`${bridge.base}/api/local/status`, { headers: bridge.headers }).then((r) => {
                        if (!r.ok) throw new Error(`HTTP ${r.status}`);
                        return r.json();
                    }),
                    fetch(`${bridge.base}/api/local/renders`, { headers: bridge.headers }).then((r) => {
                        if (!r.ok) throw new Error(`HTTP ${r.status}`);
                        return r.json();
                    })
                ]);
                const videos = (rendersRes?.renders || []).filter((f) => f.kind === 'video');
                let imported = 0;
                if (videos.length > 0 && sceneRows.length > 0) {
                    const count = Math.min(videos.length, sceneRows.length);
                    for (let i = 0; i < count; i++) {
                        try {
                            const blob = await fetch(`${bridge.base}${videos[i].url}`, { headers: bridge.headers }).then((r) => r.blob());
                            const file = new File([blob], videos[i].name, { type: blob.type || 'video/mp4' });
                            await loadFileIntoSlot(file, i);
                            imported++;
                        } catch (impErr) {
                            console.debug('Skip local render file:', videos[i]?.name, impErr);
                        }
                    }
                    if (imported > 0) {
                        renderVisualMediaSlots();
                        redrawStagePreview();
                    }
                }
                const vbTxt = statusRes?.voicebox?.online ? `Voicebox OK (${statusRes.voicebox.profiles} giọng)` : 'Voicebox offline';
                const exTxt = statusRes?.explainerSkill?.runtimeInstalled ? 'Explainer 3D Engine OK' : (statusRes?.explainerSkill?.installed ? 'Explainer Skill OK' : 'Chưa cài Explainer Skill');
                const ffTxt = statusRes?.ffmpeg?.installed ? 'FFmpeg OK' : 'Thiếu FFmpeg';
                App.toast.show(`${vbTxt} • ${exTxt} • ${ffTxt}${imported > 0 ? ` • Đã nạp ${imported} clip từ renders/` : ' • Đã xuất renders/explainer-brief.json'}`, 'info', { duration: 6000 });
            } catch (err) {
                App.toast.show(err?.message?.includes('401') ? 'Sai Mã PIN Studio Bridge — kiểm tra lại tab Brand Kit & Key!' : 'Không kết nối được Local Studio Server (kiểm tra "npm run tunnel" / "npm start" trên Mac).', 'warning', { duration: 6000 });
            } finally {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        });

        document.getElementById('btn-st-render-github-explainer')?.addEventListener('click', async () => {
            const btn = document.getElementById('btn-st-render-github-explainer');
            if (!btn || btn.disabled) return;
            const bridge = getBridgeTarget();
            if (!bridge.active) {
                App.toast.show('Trên Mobile: nhập Remote Bridge URL + PIN trong tab "Brand Kit & Key" để điều khiển Mac render Three.js + FFmpeg!', 'info', { duration: 6500 });
                return;
            }
            if (!sceneRows.length) {
                App.toast.show('Hãy tạo kịch bản ở Mục 1–2 trước khi Render 3D GitHub!', 'warning');
                return;
            }
            btn.disabled = true;
            const prev = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang render Three.js...</span>';
            setStudioProgress(30, 'Đang dựng Three.js Physical World + Giọng Việt + -14 LUFS trên Mac...');
            try {
                const defaultVoice = /Charon|Fenrir/i.test(document.getElementById('st-voice')?.value || '') ? 'vi-VN-NamMinhNeural' : 'vi-VN-HoaiMyNeural';
                const res = await fetch(`${bridge.base}/api/local/render-explainer`, {
                    method: 'POST',
                    headers: { ...bridge.headers, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        title: currentTitle || 'Explainer 3D Video',
                        aspectRatio: currentAspectRatio,
                        style: document.getElementById('st-visual-style')?.value || 'explainer-pro',
                        scenes: sceneRows.map((r) => r.text),
                        voice: defaultVoice
                    })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data?.ok || !data?.url) {
                    throw new Error(data?.error || `HTTP ${res.status}`);
                }
                const blob = await fetch(`${bridge.base}${data.url}`, { headers: bridge.headers }).then((r) => r.blob());
                currentExportBlob = blob;
                currentExportFilename = data.filename || 'explainer-github-3d.mp4';
                const dlUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = dlUrl;
                a.download = currentExportFilename;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(dlUrl), 4000);
                setStudioProgress(100, `Đã render xong ${currentExportFilename} (${data.duration}s) trong renders/!`, 'done');
                App.toast.show(`Đã xuất & tải về ${currentExportFilename} (renders/${currentExportFilename})!`);
            } catch (err) {
                setStudioProgress(0, err?.message || 'Lỗi Render 3D GitHub.', 'error');
                App.toast.show(err?.message || 'Lỗi Render 3D GitHub.', 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        });

        document.getElementById('st-tts-engine')?.addEventListener('change', (e) => {
            const vbBar = document.getElementById('st-voicebox-bar');
            if (vbBar) vbBar.classList.toggle('hidden', e.target.value !== 'voicebox');
        });
        document.getElementById('btn-st-voicebox-sync')?.addEventListener('click', async () => {
            const btn = document.getElementById('btn-st-voicebox-sync');
            const sel = document.getElementById('st-voicebox-profile');
            if (!btn || btn.disabled) return;
            btn.disabled = true;
            const prev = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang quét...</span>';
            try {
                const profiles = await App.ttsService.fetchVoiceboxProfiles();
                if (sel && profiles.length > 0) {
                    sel.innerHTML = profiles
                        .map((p) => `<option value="${escapeHtml(p.id)}">🎙️ ${escapeHtml(p.name)}</option>`)
                        .join('');
                    App.toast.show(`Đã kết nối Voicebox & tải ${profiles.length} giọng clone!`);
                } else {
                    App.toast.show('Kết nối được Voicebox nhưng chưa có Voice Profile nào. Hãy tạo 1 profile trong Voicebox trước.', 'warning');
                }
            } catch (err) {
                App.toast.show(err.message || 'Không kết nối được Voicebox Local.', 'error', { duration: 6000 });
            } finally {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        });

        // VRM upload
        document.getElementById('st-upload-vrm')?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file || !App.stage3d) return;
            try {
                const res = await App.stage3d.loadVrmFromFile(file);
                if (res.ok) App.toast.show(`Đã nạp nhân vật 3D VRM "${res.name}"!`);
            } catch (err) {
                App.toast.show(err.message || 'Lỗi nạp file .vrm', 'error');
            }
        });

        // Step 4: Audio & Build
        document.getElementById('btn-st-preview-bgm')?.addEventListener('click', () => {
            App.mediaEngine.unlockAudioSync();
            const bgm = document.getElementById('st-bgm')?.value || 'upbeat';
            if (bgm !== 'none') App.mediaEngine.previewBgmSample(bgm, 4.0);
        });
        document.getElementById('st-upload-bgm')?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const ctxA = App.mediaEngine.unlockAudioSync({ skipHtmlAudio: true });
                const decoded = await ctxA.decodeAudioData(await file.arrayBuffer());
                App.mediaEngine.setCustomBgmBuffer?.(decoded, file.name);
                const bgmSel = document.getElementById('st-bgm');
                if (bgmSel) bgmSel.value = 'custom';
                App.toast.show(`Đã nạp nhạc riêng: "${file.name}"`);
            } catch (_) {
                App.toast.show('Không đọc được file nhạc.', 'error');
            }
        });
        document.getElementById('st-bgm-vol')?.addEventListener('input', (e) => {
            const v = parseFloat(e.target.value) || 0;
            App.mediaEngine.setBgmVolume?.(v);
            const lbl = document.getElementById('st-bgm-vol-lbl');
            if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
        });
        document.getElementById('btn-st-build-video')?.addEventListener('click', handleBuildVideo);

        // Step 5 & Stage controls
        document.getElementById('st-target-duration')?.addEventListener('change', updateDurationMeterUI);
        document.getElementById('st-speed')?.addEventListener('change', updateDurationMeterUI);
        document.getElementById('st-aspect-ratio')?.addEventListener('change', (e) => {
            applyAspectRatioAndStage(e.target.value || '9:16', { redraw: true });
        });
        document.getElementById('st-export-quality')?.addEventListener('change', () => {
            applyAspectRatioAndStage(currentAspectRatio, { redraw: false });
        });
        document.getElementById('st-subtitles')?.addEventListener('change', (e) => {
            const val = e.target.value;
            const enabled = val !== 'off';
            const style = enabled ? val : 'brand-yellow';
            App.mediaEngine.setSubtitleStyle?.(style);
            const scenes = App.mediaEngine.getScenes();
            scenes.forEach((sc) => {
                sc.showSubtitles = enabled;
                sc.subtitleStyle = style;
            });
            redrawStagePreview();
        });
        document.getElementById('st-timeline-chips')?.addEventListener('click', (e) => {
            const chip = e.target.closest('button[data-seek-scene]');
            if (!chip) return;
            if (!ensureBuiltScenesReady()) {
                App.toast.show('Hãy bấm "Dựng Giọng & Video" để tạo timeline thật trước khi tua.', 'warning');
                return;
            }
            const idx = Number(chip.dataset.seekScene);
            const scenes = App.mediaEngine.getScenes();
            let t = 0;
            for (let i = 0; i < idx && i < scenes.length; i++) t += scenes[i].duration || 3;
            App.mediaEngine.seekTo(t + 0.05);
        });
        document.getElementById('btn-st-play')?.addEventListener('click', () => {
            if (!isVideoFormat()) {
                App.toast.show('Định dạng Post ảnh/text không cần phát video.', 'info');
                return;
            }
            if (!ensureBuiltScenesReady()) {
                App.toast.show('Hãy bấm "Dựng Giọng & Video" bên dưới khung xem trước để AI dựng giọng & hình trước khi phát.', 'warning');
                return;
            }
            App.mediaEngine.unlockAudioSync();
            const st = App.mediaEngine.getPlaybackState();
            const bgm = document.getElementById('st-bgm')?.value || 'upbeat';
            if (st.isPlaying) App.mediaEngine.pausePlayback();
            else App.mediaEngine.startPlayback({ startAt: st.currentTime || 0, bgmStyle: bgm });
        });
        if (scrubber) {
            scrubber.addEventListener('input', (e) => {
                if (!ensureBuiltScenesReady()) return;
                scrubberSeeking = true;
                App.mediaEngine.renderFrameAtTime(parseFloat(e.target.value) || 0);
            });
            scrubber.addEventListener('change', (e) => {
                if (!ensureBuiltScenesReady()) return;
                scrubberSeeking = false;
                App.mediaEngine.seekTo(parseFloat(e.target.value) || 0);
            });
        }
        document.getElementById('btn-st-export-mp4')?.addEventListener('click', handleExportMp4);
        document.getElementById('btn-st-export-png')?.addEventListener('click', handleExportPostPng);
        document.getElementById('btn-st-export-carousel-png')?.addEventListener('click', handleExportPostPng);
        document.getElementById('btn-st-export-carousel-zip')?.addEventListener('click', handleExportCarouselZip);
        document.getElementById('btn-st-export-thumb')?.addEventListener('click', handleExportYouTubeThumbnail);
        document.getElementById('btn-st-download-srt')?.addEventListener('click', () => {
            const scenes = App.mediaEngine.getScenes();
            if (!scenes.length) return App.toast.show('Hãy dựng video trước khi tải .SRT!', 'warning');
            const srt = App.productionPipeline.buildSrtFromScenes(scenes);
            App.productionPipeline.downloadTextFile('chuyen-gi-cung-ke.srt', srt, 'application/x-subrip;charset=utf-8');
            App.toast.show('Đã tải file phụ đề .SRT!');
        });
        document.getElementById('btn-st-download-capcut')?.addEventListener('click', async () => {
            const scenes = App.mediaEngine.getScenes();
            if (!scenes.length) return App.toast.show('Hãy dựng video trước khi đóng gói CapCut!', 'warning');
            const bgm = document.getElementById('st-bgm')?.value || 'upbeat';
            const files = [
                { name: 'subtitles.srt', content: App.productionPipeline.buildSrtFromScenes(scenes) },
                { name: 'script-and-prompts.txt', content: scenes.map((s, i) => `CẢNH ${i + 1}\nThoại: ${s.text}\nPrompt: ${s.visualPrompt || ''}\n`).join('\n') }
            ];
            const wavUrl = await App.mediaEngine.prepareMixedPreviewWavUrl?.(bgm).catch(() => '');
            if (wavUrl) {
                const buf = new Uint8Array(await (await fetch(wavUrl)).arrayBuffer());
                files.push({ name: 'audio-mix.wav', bytes: buf });
            }
            const zip = App.productionPipeline.createZipBlob(files);
            const url = URL.createObjectURL(zip);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'chuyen-gi-cung-ke-capcut-pack.zip';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 3000);
            App.toast.show('Đã tải gói CapCut (.SRT + .WAV + Script)!');
        });

        // Step 6 actions
        document.getElementById('btn-st-copy-caption')?.addEventListener('click', async () => {
            const txt = document.getElementById('st-social-caption')?.value || '';
            await copyToClipboard(txt);
            App.toast.show('Đã copy Bài đăng & Hashtag!');
        });
        document.getElementById('btn-st-opt-3plat')?.addEventListener('click', async () => {
            const btn = document.getElementById('btn-st-opt-3plat');
            if (!btn || btn.disabled) return;
            btn.disabled = true;
            const prev = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang tối ưu 3 kênh...</span>';
            try {
                const captionSourceScenes = isVideoFormat()
                    ? sceneRows.map((r) => r.text).filter(Boolean)
                    : [currentHeadline, currentPostText, currentSubheadline].filter(Boolean);
                if (captionSourceScenes.length === 0 && !currentTitle) {
                    App.toast.show('Hãy tạo kịch bản hoặc bài viết từ AI trước khi tối ưu Caption!', 'warning');
                    return;
                }
                const mp = await App.geminiApi.generateMultiPlatformCaptions({
                    title: currentTitle || currentHeadline,
                    scenes: captionSourceScenes,
                    tone: document.getElementById('st-tone')?.value || 'comedy-45s'
                });
                const combined = [
                    `📱 TIKTOK:\n${mp.tiktok.title}\n${mp.tiktok.caption}\n${mp.tiktok.hashtags}`,
                    `📘 FACEBOOK REELS:\n${mp.reels.title}\n${mp.reels.caption}\n${mp.reels.hashtags}`,
                    `▶️ YOUTUBE SHORTS:\n${mp.shorts.title}\n${mp.shorts.caption}\n${mp.shorts.hashtags}`
                ].join('\n\n────────────────\n\n');
                const area = document.getElementById('st-social-caption');
                if (area) area.value = combined;
                App.toast.show('Đã tối ưu tiêu đề & caption cho TikTok, Reels và Shorts!');
            } catch (err) {
                App.toast.show(err.message || 'Không tối ưu được caption.', 'warning');
            } finally {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        });
        document.getElementById('btn-st-save-planner')?.addEventListener('click', handleSaveToPlanner2x6);
        document.getElementById('btn-st-copy-text-final')?.addEventListener('click', async () => {
            await copyToClipboard([currentHeadline, currentPostText, currentHashtags].filter(Boolean).join('\n\n'));
            App.toast.show('Đã copy toàn bộ Post Text!');
        });
    }

    App.studioWorkspace = { init, openPayloadFromStore, setStep, applyContentFormat };
})(window);

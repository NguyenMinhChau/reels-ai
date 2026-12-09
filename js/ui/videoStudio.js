/* ==========================================================================
   AI Reels Video & Voice Studio Modal Controller
   - Supports 2D Motion Infographic & Photo/AI Reels modes
   - No auto-API call on modal open (prevents API spam!)
   - Smart scene diff caching + AbortController cancellation
   - Interactive Play/Pause/Scrubbing & Fast MP4/WebM Export + Mobile Share
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { MOTION_TYPES } = App.CONFIG;
    const { splitScriptIntoScenes, splitTextIntoVisualBeats, hashString, escapeHtml, copyToClipboard } = App.utils;

    const MAX_DIALOGUE_SCENES = 65;
    let customImages = [];
    let flowSceneSlots = [];
    let flowPromptAbortController = null;
    let currentTopicHashtags = '';
    let lastChapterAudioMeta = [];
    let cachedChapterAudios = [];
    const beatAudioCache = new Map();
    let lastVoiceSessionKey = '';
    let generationAbortController = null;
    let rewriteAbortController = null;
    let importAbortController = null;
    let auditAbortController = null;
    let pendingSafeFixScenes = null;
    let exportAbortController = null;
    let socialAbortController = null;
    let lastExportedFile = null;
    let isSeeking = false;
    let activeMobileTab = 'edit';
    let studioExportReady = false;
    let studioGenerateBusy = false;
    let studioExportBusy = false;
    let resizeSlotBound = false;

    function revokeLastExport() {
        if (lastExportedFile?.url) {
            try {
                URL.revokeObjectURL(lastExportedFile.url);
            } catch (_) {}
        }
        lastExportedFile = null;
        document.getElementById('vs-export-ready-box')?.classList.add('hidden');
        const wavBtn = document.getElementById('btn-download-wav');
        if (wavBtn) {
            wavBtn.classList.add('hidden');
            wavBtn.href = '#';
        }
        const previewVid = document.getElementById('vs-exported-preview');
        if (previewVid) {
            try {
                previewVid.pause();
                previewVid.removeAttribute('src');
                previewVid.load();
            } catch (_) {}
            previewVid.classList.add('hidden');
        }
    }

    function getSceneInputs() {
        const container = document.getElementById('vs-scenes-container');
        if (!container) return [];
        return Array.from(container.querySelectorAll('input[data-scene-input]'));
    }

    function formatApproxDurationLabel(sec) {
        const s = Math.max(1, Math.round(sec));
        if (s < 60) return `~${s}s`;
        const m = Math.floor(s / 60);
        const rem = s % 60;
        return rem > 0 ? `~${m}p ${String(rem).padStart(2, '0')}s` : `~${m} phút`;
    }

    function updateSceneCountUI() {
        const inputs = getSceneInputs();
        const count = inputs.length;
        const wordSum = inputs.reduce((sum, el) => sum + ((el?.value || '').trim().split(/\s+/).filter(Boolean).length || 12), 0);
        const estSec = Math.max(count * 3.2, Math.round(wordSum * 0.35));
        const label = document.getElementById('vs-scenes-count-label');
        if (label) {
            label.innerHTML = `<i class="fa-solid fa-microphone-lines text-[#105aff] dark:text-[#709bff] mr-1"></i> Lời thoại (${count} cảnh · ${formatApproxDurationLabel(estSec)})`;
        }
        const addBtn = document.getElementById('btn-add-scene');
        if (addBtn) {
            addBtn.disabled = count >= MAX_DIALOGUE_SCENES;
        }
    }

    function renderSceneInputs(scenesArray) {
        const container = document.getElementById('vs-scenes-container');
        if (!container) return;
        const list = Array.isArray(scenesArray) && scenesArray.length >= 2 ? scenesArray.slice(0, MAX_DIALOGUE_SCENES) : ['', '', '', '', ''];
        const canDelete = list.length > 2;

        container.innerHTML = '';
        list.forEach((sceneVal, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === list.length - 1;
            const badgeText = isFirst ? '1. Hook' : isLast ? `${idx + 1}. Kết/CTA` : `${idx + 1}. Cảnh ${idx + 1}`;
            const badgeCls = isFirst
                ? 'text-[#ff5900] dark:text-[#ff7a33] bg-[#fff0e8] dark:bg-[#2a1c12]'
                : isLast
                    ? 'text-[#16a34a] dark:text-emerald-300 bg-[#dcfce7] dark:bg-emerald-500/20'
                    : 'text-[#105aff] dark:text-[#709bff] bg-[#eef4ff] dark:bg-[#18233d]';

            const row = document.createElement('div');
            row.className = 'flex items-center gap-1.5 min-w-0';
            row.innerHTML = `
                <span class="w-16 shrink-0 text-[10px] font-mono font-extrabold ${badgeCls} px-1.5 py-1 rounded-lg text-center truncate">${badgeText}</span>
                <input type="text" data-scene-input="${idx}" value="${escapeHtml(sceneVal || '')}" placeholder="Nhập lời thoại cảnh ${idx + 1}..." class="w-full min-w-0 px-3 py-1.5 rounded-xl border border-[#d0d5db] dark:border-white/15 text-xs bg-white dark:bg-[#0e1419] focus:outline-none focus:border-[#105aff]" />
                <button type="button" data-remove-scene="${idx}" ${canDelete ? '' : 'disabled'} class="w-7 h-7 rounded-lg text-[#8a949a] hover:text-[#dc2626] hover:bg-[#fee2e2] dark:hover:bg-rose-500/15 disabled:opacity-30 disabled:cursor-not-allowed shrink-0 flex items-center justify-center transition cursor-pointer" title="Xóa cảnh này">
                    <i class="fa-solid fa-xmark text-xs"></i>
                </button>
            `;
            container.appendChild(row);
        });
        updateSceneCountUI();
        renderFlowBridgeList();
    }

    function updateStudioProgress(pct, text, statusType = 'loading') {
        syncStudioFeedbackSlot();
        const box = document.getElementById('vs-progress-box');
        const pctEl = document.getElementById('vs-progress-pct');
        const barEl = document.getElementById('vs-progress-bar');
        const textEl = document.getElementById('vs-progress-text');
        if (!box || !pctEl || !barEl || !textEl) return;

        box.classList.remove('hidden');
        pctEl.textContent = `${pct}%`;
        barEl.style.width = `${pct}%`;

        const iconHtml =
            statusType === 'done'
                ? '<i class="fa-solid fa-circle-check text-emerald-600 mr-1.5"></i>'
                : statusType === 'error'
                    ? '<i class="fa-solid fa-circle-exclamation text-rose-600 mr-1.5"></i>'
                    : '<i class="fa-solid fa-spinner fa-spin mr-1.5"></i>';

        textEl.innerHTML = `${iconHtml}<span></span>`;
        if (textEl.lastElementChild) {
            textEl.lastElementChild.textContent = text;
        } else {
            textEl.textContent = text;
        }
    }

    function syncStudioFeedbackSlot() {
        const isMobilePreview = activeMobileTab === 'preview' && ((global.innerWidth || 1280) < 1024);
        const previewSlot = document.getElementById('vs-preview-feedback-slot');
        const editProgressSlot = document.getElementById('vs-edit-progress-slot');
        const editReadySlot = document.getElementById('vs-edit-ready-slot');
        const progressBox = document.getElementById('vs-progress-box');
        const readyBox = document.getElementById('vs-export-ready-box');

        if (isMobilePreview && previewSlot) {
            if (progressBox && progressBox.parentNode !== previewSlot) previewSlot.appendChild(progressBox);
            if (readyBox && readyBox.parentNode !== previewSlot) previewSlot.appendChild(readyBox);
        } else {
            if (progressBox && editProgressSlot && progressBox.parentNode !== editProgressSlot) editProgressSlot.appendChild(progressBox);
            if (readyBox && editReadySlot && readyBox.parentNode !== editReadySlot) editReadySlot.appendChild(readyBox);
        }
    }

    function syncStudioActionButtons({ exportReady, generateBusy, exportBusy } = {}) {
        if (typeof exportReady === 'boolean') studioExportReady = exportReady;
        if (typeof generateBusy === 'boolean') studioGenerateBusy = generateBusy;
        if (typeof exportBusy === 'boolean') studioExportBusy = exportBusy;

        const btnGen = document.getElementById('btn-generate-ai-assets');
        const btnPreviewGen = document.getElementById('btn-preview-generate-ai');
        const btnExp = document.getElementById('btn-export-video');
        const btnPreviewExp = document.getElementById('btn-preview-export-video');
        const hintEl = document.getElementById('vs-preview-export-hint');

        const genDisabled = studioGenerateBusy || studioExportBusy;
        const expDisabled = !studioExportReady || studioGenerateBusy || studioExportBusy;

        if (btnGen) btnGen.disabled = genDisabled;
        if (btnPreviewGen) {
            btnPreviewGen.disabled = genDisabled;
            btnPreviewGen.innerHTML = studioGenerateBusy
                ? '<i class="fa-solid fa-spinner fa-spin shrink-0"></i><span class="truncate">Đang dựng Video &amp; AI...</span>'
                : studioExportReady
                    ? '<i class="fa-solid fa-rotate shrink-0"></i><span class="truncate">Tạo lại Video &amp; Giọng Đọc</span>'
                    : '<i class="fa-solid fa-wand-magic-sparkles shrink-0"></i><span class="truncate">1. Tạo Video &amp; Giọng Đọc AI</span>';
        }

        const expHtml = studioExportBusy
            ? '<i class="fa-solid fa-spinner fa-spin shrink-0"></i><span class="truncate">Đang xuất Video...</span>'
            : '<i class="fa-solid fa-download shrink-0"></i><span class="truncate">Xuất &amp; Tải Video Về Máy</span>';

        if (btnExp) {
            btnExp.disabled = expDisabled;
            btnExp.innerHTML = studioExportBusy
                ? expHtml
                : '<i class="fa-solid fa-download shrink-0"></i><span class="truncate">2. Xuất &amp; Tải Video Về Máy</span>';
        }
        if (btnPreviewExp) {
            btnPreviewExp.disabled = expDisabled;
            btnPreviewExp.innerHTML = expHtml;
        }

        if (hintEl) {
            hintEl.textContent = studioExportBusy
                ? 'Đang đóng gói video... Vui lòng giữ màn hình sáng.'
                : studioExportReady
                    ? 'Video đã sẵn sàng — bấm nút xanh bên trên để xuất & lưu file về máy.'
                    : 'Bấm 1. Tạo Video & Giọng Đọc AI trước để mở khóa nút Xuất Video.';
        }
    }

    function setStudioMobileTab(tab = 'edit') {
        activeMobileTab = tab === 'preview' ? 'preview' : 'edit';
        const colEdit = document.getElementById('vs-col-edit');
        const colPreview = document.getElementById('vs-col-preview');
        const isPreview = activeMobileTab === 'preview';
        if (colEdit) colEdit.classList.toggle('hidden', isPreview);
        if (colPreview) {
            colPreview.classList.toggle('hidden', !isPreview);
            colPreview.classList.toggle('flex', isPreview);
        }
        document.querySelectorAll('#vs-mobile-tabs button[data-vs-mob-tab]').forEach((b) => {
            const active = b.dataset.vsMobTab === activeMobileTab;
            b.className = active
                ? 'h-9 px-3 rounded-xl bg-white dark:bg-[#1d2630] text-[#105aff] dark:text-[#709bff] shadow-sm text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer'
                : 'h-9 px-3 rounded-xl text-[#5a666c] dark:text-white/65 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer';
        });
        syncStudioFeedbackSlot();
        if (isPreview) {
            const st = App.mediaEngine.getPlaybackState();
            if (App.mediaEngine.getScenes().length > 0) App.mediaEngine.renderFrameAtTime(st.currentTime || 0);
        }
    }

    function updateImageStatusLabel() {
        const count = customImages.filter(Boolean).length;
        const label = document.getElementById('vs-img-status');
        if (!label) return;
        label.textContent = count > 0 ? `Đã chọn ${count} ảnh/video thật` : 'Tự tìm cảnh thật HD';
    }

    function syncPlaybackUI(playbackState) {
        const playIcon = document.getElementById('icon-preview-play');
        const scrubber = document.getElementById('vs-scrubber');

        if (playIcon) {
            playIcon.className = playbackState.isPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play ml-0.5';
        }
        if (scrubber && !isSeeking && playbackState.totalDuration > 0) {
            scrubber.max = String(playbackState.totalDuration);
            scrubber.value = String(playbackState.currentTime);
        }
    }

    function pickDefaultBgmForTitle(title) {
        const lower = (title || '').toLowerCase();
        if (/cảnh báo|lừa đảo|cháy|nổ|ổ điện|cốp xe|hỏng/.test(lower)) return 'alert';
        if (/ngủ|đêm|chữa lành|piano|21 giờ|stress/.test(lower)) return 'healing';
        if (/nhắc|uống nước|bố mẹ|lofi|lo-fi|tập trung/.test(lower)) return 'lofi';
        if (/sáng|5h30|năng lượng/.test(lower)) return 'morning';
        return 'upbeat';
    }

    function setSocialCaptionPreview(captionRes) {
        const area = document.getElementById('vs-social-caption');
        if (area && captionRes?.fullPost) {
            area.value = captionRes.fullPost;
        }
    }

    function isStudioDomMounted() {
        return Boolean(document.getElementById('reels-canvas') && document.getElementById('vs-scenes-container'));
    }

    function open({ title, scenes, hashtags = '' }) {
        if (!isStudioDomMounted()) {
            App.router?.handoffToStudio?.({ type: 'custom', payload: { title, scenes, hashtags } });
            return;
        }
        App.mediaEngine.stopPlayback();
        cancelOngoingRequests();
        revokeLastExport();

        const initialScenes = Array.isArray(scenes) && scenes.length >= 2 ? scenes.slice(0, MAX_DIALOGUE_SCENES) : ['', '', '', '', ''];
        customImages = [];
        clearAllFlowClips({ resetPrompts: true });
        currentTopicHashtags = String(hashtags || '').trim();
        lastChapterAudioMeta = [];
        cachedChapterAudios = [];
        isSeeking = false;
        updateImageStatusLabel();

        const titleInput = document.getElementById('vs-title');
        if (titleInput) titleInput.value = title || '';

        const bgmSelect = document.getElementById('vs-bgm');
        if (bgmSelect) bgmSelect.value = pickDefaultBgmForTitle(title);

        const targetSel = document.getElementById('vs-target-scenes');
        if (targetSel) {
            if (initialScenes.length >= 50) targetSel.value = '60';
            else if (initialScenes.length >= 34) targetSel.value = '40';
            else if (initialScenes.length >= 25) targetSel.value = '28';
            else if (initialScenes.length >= 18) targetSel.value = '22';
            else if (initialScenes.length >= 14) targetSel.value = '15';
            else if (initialScenes.length >= 10) targetSel.value = '12';
            else if (initialScenes.length >= 7) targetSel.value = '8';
            else targetSel.value = '5';
        }

        renderSceneInputs(initialScenes);
        const capArea = document.getElementById('vs-social-caption');
        if (capArea) {
            capArea.value = currentTopicHashtags ? currentTopicHashtags : '';
        }

        const uploadInput = document.getElementById('vs-upload-images');
        if (uploadInput) uploadInput.value = '';

        syncStudioActionButtons({ exportReady: false, generateBusy: false, exportBusy: false });
        syncStudioFeedbackSlot();
        document.getElementById('vs-safety-report')?.classList.add('hidden');
        pendingSafeFixScenes = null;
        document.getElementById('vs-playback-controls')?.classList.add('hidden');
        document.getElementById('vs-timer-badge')?.classList.add('hidden');
        document.getElementById('vs-progress-box')?.classList.add('hidden');
        document.getElementById('btn-unmute-mobile-audio')?.classList.add('hidden');

        App.mediaEngine.drawPlaceholderCanvas(title || 'Nhập từ khóa hoặc dán nội dung để AI dựng video');
    }

    function ensureWorkspaceReady() {
        const pending = App.router?.consumeStudioHandoff?.();
        if (pending) {
            if (pending.type === 'template' && pending.templateId) {
                openFromTemplate(pending.templateId);
                return;
            }
            if (pending.type === 'userScript' && pending.userScriptId) {
                openFromUserScript(pending.userScriptId);
                return;
            }
            if (pending.type === 'custom' && pending.payload) {
                open(pending.payload);
                return;
            }
        }
        const inputs = getSceneInputs();
        if (!inputs || inputs.length === 0) {
            openFromScratch();
        } else if (App.mediaEngine.getScenes().length === 0) {
            const title = document.getElementById('vs-title')?.value?.trim();
            App.mediaEngine.drawPlaceholderCanvas(title || 'Nhập từ khóa hoặc dán nội dung để AI dựng video');
        }
    }

    function openFromScratch() {
        if (!isStudioDomMounted()) {
            App.router?.clearStudioHandoff?.();
            App.router?.switchTab?.('studio');
            return;
        }
        open({
            title: '',
            scenes: ['', ''],
            hashtags: ''
        });
        const kwInput = document.getElementById('vs-keyword-input');
        if (kwInput) {
            kwInput.value = '';
            setTimeout(() => kwInput.focus(), 60);
        }
    }

    let keywordDumpAbortController = null;
    async function handleStudioDumpKeyword(autoGenerate = false) {
        const kwInput = document.getElementById('vs-keyword-input');
        const btn = document.getElementById('btn-studio-dump-keyword');
        const keyword = kwInput?.value.trim() || '';
        if (!keyword) {
            App.toast.show('Hãy nhập từ khóa chủ đề để AI tự viết kịch bản & các cảnh quay!', 'warning');
            kwInput?.focus();
            return;
        }
        if (!btn || btn.disabled) return;

        const tone = document.getElementById('vs-tone')?.value || 'viral';
        const targetCount = parseInt(document.getElementById('vs-target-scenes')?.value || '8', 10) || 8;

        btn.disabled = true;
        const prevHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>AI đang dump...</span>';

        if (keywordDumpAbortController) keywordDumpAbortController.abort();
        keywordDumpAbortController = new AbortController();

        try {
            const res = await App.geminiApi.dumpTopicToStudioContent({
                keyword,
                tone,
                targetCount,
                onProgress: (part, total) => {
                    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang viết phần ${part}/${total}...</span>`;
                },
                signal: keywordDumpAbortController.signal
            });
            const titleInput = document.getElementById('vs-title');
            if (titleInput) titleInput.value = res.title || keyword;
            currentTopicHashtags = res.hashtags || '';
            if (Array.isArray(res.scenes) && res.scenes.length >= 2) {
                renderSceneInputs(res.scenes);
            }
            if (res.fullPost) setSocialCaptionPreview(res);
            lastChapterAudioMeta = [];
            cachedChapterAudios = [];
            App.mediaEngine.drawPlaceholderCanvas(res.title || keyword);
            App.toast.show(`AI đã dump xong "${res.title}" gồm ${res.scenes.length} cảnh lời thoại!`);
            if (autoGenerate) {
                setTimeout(() => handleGenerateAssets(), 60);
            }
        } catch (err) {
            if (err.name === 'AbortError') return;
            if (err.code === 'INVALID_API_KEY') {
                App.toast.show(err.message, 'warning', {
                    actionLabel: 'Cài Key',
                    onAction: () => App.modals.openSettingsModal()
                });
            } else {
                App.toast.show(err.message || 'Không thể dump nội dung từ khóa lúc này.', 'error');
            }
        } finally {
            btn.disabled = false;
            btn.innerHTML = prevHtml;
            keywordDumpAbortController = null;
        }
    }

    function openFromTemplate(templateId) {
        if (!isStudioDomMounted()) {
            App.router?.handoffToStudio?.({ type: 'template', templateId });
            return;
        }
        const tpl = App.store.getState().templates.find((t) => t.id === templateId);
        if (!tpl) return;
        open({
            title: tpl.title,
            scenes: splitScriptIntoScenes(tpl.hook, tpl.body, tpl.cta),
            hashtags: tpl.hashtags || ''
        });
    }

    function openFromUserScript(userScriptId) {
        if (!isStudioDomMounted()) {
            App.router?.handoffToStudio?.({ type: 'userScript', userScriptId });
            return;
        }
        const item = App.store.getState().userScripts.find((s) => s.id === userScriptId);
        if (!item) return;
        const scenes =
            Array.isArray(item.scenes) && item.scenes.length >= 2
                ? item.scenes
                : splitScriptIntoScenes(item.hook, item.body, item.cta);
        open({
            title: item.title,
            scenes,
            hashtags: item.hashtags || ''
        });
    }

    function cancelOngoingRequests() {
        if (keywordDumpAbortController) {
            keywordDumpAbortController.abort();
            keywordDumpAbortController = null;
        }
        if (generationAbortController) {
            generationAbortController.abort();
            generationAbortController = null;
        }
        if (rewriteAbortController) {
            rewriteAbortController.abort();
            rewriteAbortController = null;
        }
        if (importAbortController) {
            importAbortController.abort();
            importAbortController = null;
        }
        if (auditAbortController) {
            auditAbortController.abort();
            auditAbortController = null;
        }
        if (exportAbortController) {
            exportAbortController.abort();
            exportAbortController = null;
        }
        if (socialAbortController) {
            socialAbortController.abort();
            socialAbortController = null;
        }
        if (keywordDumpAbortController) {
            keywordDumpAbortController.abort();
            keywordDumpAbortController = null;
        }
        if (flowPromptAbortController) {
            flowPromptAbortController.abort();
            flowPromptAbortController = null;
        }
    }

    function close() {
        cancelOngoingRequests();
        App.mediaEngine.stopPlayback();
        revokeLastExport();
        const btnGen = document.getElementById('btn-generate-ai-assets');
        if (btnGen) btnGen.disabled = false;
        App.router.switchBack?.();
    }

    function handleCustomImagesUpload(e) {
        const files = Array.from(e.target.files || []).slice(0, 12);
        if (files.length === 0) return;

        customImages = [];
        let loaded = 0;
        const finishOne = () => {
            loaded++;
            if (loaded === files.length) {
                updateImageStatusLabel();
                App.toast.show(`Đã tải lên ${files.length} ảnh / video thật của bạn!`);
            }
        };

        files.forEach((file, idx) => {
            if (String(file.type || '').startsWith('video/')) {
                const url = URL.createObjectURL(file);
                const video = document.createElement('video');
                video.muted = true;
                video.playsInline = true;
                video.loop = true;
                video.preload = 'auto';
                video.src = url;
                let done = false;
                const onReady = () => {
                    if (done) return;
                    done = true;
                    customImages[idx] = { kind: 'video', videoEl: video, posterImg: null };
                    finishOne();
                };
                video.addEventListener('loadeddata', onReady, { once: true });
                video.addEventListener('error', () => {
                    if (done) return;
                    done = true;
                    finishOne();
                }, { once: true });
                return;
            }

            const reader = new FileReader();
            reader.onload = (ev) => {
                const img = new Image();
                img.onload = () => {
                    customImages[idx] = img;
                    finishOne();
                };
                img.src = ev.target.result;
            };
            reader.readAsDataURL(file);
        });
    }

    function createEmptyFlowSlot() {
        return {
            prompt: '',
            cameraMove: '',
            durationHint: '',
            kind: '',
            videoEl: null,
            posterImg: null,
            imageObj: null,
            fileName: '',
            clipDuration: 0,
            objectUrl: ''
        };
    }

    function revokeFlowSlotMedia(slot) {
        if (!slot) return;
        if (slot.videoEl) {
            try {
                slot.videoEl.pause();
                slot.videoEl.removeAttribute('src');
                slot.videoEl.load();
            } catch (_) {}
        }
        if (slot.objectUrl) {
            try {
                URL.revokeObjectURL(slot.objectUrl);
            } catch (_) {}
        }
        slot.kind = '';
        slot.videoEl = null;
        slot.posterImg = null;
        slot.imageObj = null;
        slot.fileName = '';
        slot.clipDuration = 0;
        slot.objectUrl = '';
    }

    function clearAllFlowClips({ resetPrompts = false } = {}) {
        flowSceneSlots.forEach((slot) => revokeFlowSlotMedia(slot));
        if (resetPrompts) {
            flowSceneSlots = [];
        }
        const batchInput = document.getElementById('vs-flow-batch-upload');
        if (batchInput) batchInput.value = '';
        renderFlowBridgeList();
    }

    function syncFlowSlotsLength(targetCount) {
        const count = Math.max(0, Number(targetCount) || 0);
        while (flowSceneSlots.length > count) {
            const removed = flowSceneSlots.pop();
            revokeFlowSlotMedia(removed);
        }
        while (flowSceneSlots.length < count) {
            flowSceneSlots.push(createEmptyFlowSlot());
        }
    }

    function captureVideoPosterImage(video) {
        return new Promise((resolve) => {
            try {
                const w = Math.min(540, video.videoWidth || 540);
                const h = Math.min(960, video.videoHeight || 960);
                if (!w || !h) {
                    resolve(null);
                    return;
                }
                const c = document.createElement('canvas');
                c.width = w;
                c.height = h;
                const cctx = c.getContext('2d');
                if (!cctx) {
                    resolve(null);
                    return;
                }
                cctx.drawImage(video, 0, 0, w, h);
                const dataUrl = c.toDataURL('image/jpeg', 0.75);
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => resolve(null);
                img.src = dataUrl;
            } catch (_) {
                resolve(null);
            }
        });
    }

    function loadMediaFileForFlowSlot(file) {
        return new Promise((resolve, reject) => {
            if (!file) {
                reject(new Error('Không có file hợp lệ.'));
                return;
            }
            const mime = String(file.type || '').toLowerCase();
            const isVideo = mime.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name || '');
            const objectUrl = URL.createObjectURL(file);

            if (isVideo) {
                const video = document.createElement('video');
                video.muted = true;
                video.playsInline = true;
                video.loop = true;
                video.preload = 'auto';
                video.src = objectUrl;
                let done = false;
                const finish = async () => {
                    if (done) return;
                    done = true;
                    const posterImg = await captureVideoPosterImage(video);
                    resolve({
                        kind: 'video',
                        videoEl: video,
                        posterImg,
                        imageObj: null,
                        fileName: file.name || 'flow-clip.mp4',
                        clipDuration: Number.isFinite(video.duration) ? video.duration : 0,
                        objectUrl
                    });
                };
                video.addEventListener('loadeddata', finish, { once: true });
                video.addEventListener(
                    'error',
                    () => {
                        if (done) return;
                        done = true;
                        try {
                            URL.revokeObjectURL(objectUrl);
                        } catch (_) {}
                        reject(new Error(`Không đọc được video "${file.name}".`));
                    },
                    { once: true }
                );
                return;
            }

            const img = new Image();
            img.onload = () => {
                resolve({
                    kind: 'image',
                    videoEl: null,
                    posterImg: null,
                    imageObj: img,
                    fileName: file.name || 'flow-frame.png',
                    clipDuration: 0,
                    objectUrl
                });
            };
            img.onerror = () => {
                try {
                    URL.revokeObjectURL(objectUrl);
                } catch (_) {}
                reject(new Error(`Không đọc được ảnh "${file.name}".`));
            };
            img.src = objectUrl;
        });
    }

    async function attachFileToFlowSlot(idx, file) {
        const inputs = getSceneInputs();
        syncFlowSlotsLength(inputs.length);
        if (idx < 0 || idx >= flowSceneSlots.length) return;
        try {
            const loaded = await loadMediaFileForFlowSlot(file);
            revokeFlowSlotMedia(flowSceneSlots[idx]);
            Object.assign(flowSceneSlots[idx], loaded);
            renderFlowBridgeList();
            App.toast.show(`Đã gắn "${loaded.fileName}" vào Cảnh ${idx + 1}!`);
        } catch (err) {
            App.toast.show(err?.message || 'Lỗi tải file video/ảnh.', 'error');
        }
    }

    async function handleFlowBatchUpload(e) {
        const rawFiles = Array.from(e.target.files || []);
        if (rawFiles.length === 0) return;

        const inputs = getSceneInputs();
        syncFlowSlotsLength(inputs.length);
        const sortedFiles = rawFiles
            .slice()
            .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' }));

        const assignCount = Math.min(sortedFiles.length, flowSceneSlots.length);
        let okCount = 0;
        await Promise.all(
            sortedFiles.slice(0, assignCount).map(async (file, idx) => {
                try {
                    const loaded = await loadMediaFileForFlowSlot(file);
                    revokeFlowSlotMedia(flowSceneSlots[idx]);
                    Object.assign(flowSceneSlots[idx], loaded);
                    okCount++;
                } catch (_) {}
            })
        );
        renderFlowBridgeList();
        if (sortedFiles.length > flowSceneSlots.length) {
            App.toast.show(`Đã gắn ${okCount}/${flowSceneSlots.length} clip (bỏ qua ${sortedFiles.length - flowSceneSlots.length} file dư so với số cảnh).`, 'warning');
        } else {
            App.toast.show(`Đã nạp ${okCount} clip Google Flow vào các cảnh!`);
        }
    }

    function updateFlowSummaryOnly() {
        const summaryEl = document.getElementById('vs-flow-summary');
        if (!summaryEl) return;
        const total = flowSceneSlots.length;
        const attached = flowSceneSlots.filter((s) => Boolean(s?.videoEl || s?.imageObj)).length;
        const prompted = flowSceneSlots.filter((s) => Boolean((s?.prompt || '').trim())).length;
        summaryEl.textContent = `Đã gắn ${attached}/${total} clip Flow · Prompt sẵn sàng: ${prompted}/${total}`;
    }

    function renderFlowBridgeList() {
        const listEl = document.getElementById('vs-flow-scenes-list');
        if (!listEl) return;
        const inputs = getSceneInputs();
        syncFlowSlotsLength(inputs.length);
        updateFlowSummaryOnly();

        if (document.getElementById('vs-visual-style')?.value !== 'google-flow') {
            return;
        }
        if (inputs.length === 0) {
            listEl.innerHTML = '';
            return;
        }

        listEl.innerHTML = inputs
            .map((inp, idx) => {
                const slot = flowSceneSlots[idx] || createEmptyFlowSlot();
                const text = String(inp?.value || '').trim();
                const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
                const estSec = Math.max(2.5, Math.round(words * 0.34 * 10) / 10);
                const hasMedia = Boolean(slot.videoEl || slot.imageObj);
                const durTag = slot.kind === 'video' && slot.clipDuration > 0 ? ` · ${slot.clipDuration.toFixed(1)}s` : '';

                const mediaHtml = hasMedia
                    ? `
                        <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[#dcfce7]/70 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-[11px]">
                            <div class="flex items-center gap-1.5 min-w-0 text-[#15803d] dark:text-emerald-300 font-bold">
                                <i class="fa-solid ${slot.kind === 'video' ? 'fa-film' : 'fa-image'} shrink-0"></i>
                                <span class="truncate">${escapeHtml(slot.fileName || 'clip.mp4')}${durTag}</span>
                            </div>
                            <div class="flex items-center gap-1.5 shrink-0">
                                <label class="px-2 py-0.5 rounded-lg bg-white dark:bg-[#1d2630] border border-emerald-300 dark:border-emerald-500/40 text-[#0c1b21] dark:text-white font-bold cursor-pointer hover:bg-emerald-50">
                                    Đổi
                                    <input type="file" data-flow-file-input="${idx}" accept="video/*,image/*" class="hidden" />
                                </label>
                                <button type="button" data-flow-remove-media="${idx}" class="px-2 py-0.5 rounded-lg bg-[#fee2e2] dark:bg-rose-500/20 text-[#dc2626] dark:text-rose-300 font-bold cursor-pointer">Gỡ</button>
                            </div>
                        </div>`
                    : `
                        <label class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border border-dashed border-[#709bff] dark:border-[#2c3a66] bg-[#f7f9fc] dark:bg-[#0e1419] hover:bg-[#eef4ff] dark:hover:bg-[#18233d] text-[11px] font-bold text-[#105aff] dark:text-[#709bff] cursor-pointer transition">
                            <span class="truncate"><i class="fa-solid fa-cloud-arrow-up mr-1.5"></i>Gắn file .MP4 từ Google Flow (hoặc kéo thả vào thẻ)</span>
                            <span class="px-2 py-0.5 rounded-md bg-[#eef4ff] dark:bg-[#18233d] text-[10px] shrink-0">Chọn file</span>
                            <input type="file" data-flow-file-input="${idx}" accept="video/*,image/*" class="hidden" />
                        </label>`;

                const cameraPill = slot.cameraMove
                    ? `<span class="px-2 py-0.5 rounded-full bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900] dark:text-[#ff7a33] text-[10px] font-mono font-bold shrink-0">${escapeHtml(slot.cameraMove)}${slot.durationHint ? ` · ${escapeHtml(slot.durationHint)}` : ''}</span>`
                    : '';

                return `
                    <div data-flow-card="${idx}" class="p-2.5 rounded-xl bg-white dark:bg-[#161d24] border border-[#e6e9ed] dark:border-white/10 space-y-2 transition">
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            <div class="flex items-center gap-2 min-w-0 flex-1">
                                <span class="px-2 py-0.5 rounded-lg bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] dark:text-[#709bff] text-[10px] font-mono font-extrabold shrink-0">CẢNH ${idx + 1} · ~${estSec}s</span>
                                <span class="text-[11px] font-semibold text-[#0c1b21] dark:text-white/85 truncate">${escapeHtml(text || '(Chưa nhập lời thoại)')}</span>
                            </div>
                            ${cameraPill}
                        </div>
                        ${mediaHtml}
                        <div class="flex items-start gap-1.5">
                            <textarea
                                rows="2"
                                data-flow-prompt-idx="${idx}"
                                placeholder="Bấm 'Sinh Prompt Veo cho từng cảnh' hoặc tự nhập English prompt cho Google Flow (9:16)..."
                                class="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-[#f7f9fc] dark:bg-[#0e1419] text-[11px] leading-snug text-[#0c1b21] dark:text-white focus:outline-none focus:border-[#105aff]"
                            >${escapeHtml(slot.prompt || '')}</textarea>
                            <button
                                type="button"
                                data-flow-copy-idx="${idx}"
                                class="h-9 px-2.5 rounded-xl bg-[#eef4ff] dark:bg-[#18233d] hover:bg-[#dfeaff] border border-[#c0d4ff] dark:border-[#2c3a66] text-[#105aff] dark:text-[#709bff] text-[11px] font-extrabold shrink-0 inline-flex items-center gap-1 cursor-pointer transition"
                                title="Copy Prompt Cảnh ${idx + 1} để dán vào Google Flow"
                            >
                                <i class="fa-regular fa-copy"></i>
                                <span>Copy</span>
                            </button>
                        </div>
                    </div>`;
            })
            .join('');
    }

    async function handleGenerateFlowPrompts() {
        const btn = document.getElementById('btn-flow-gen-prompts');
        if (!btn || btn.disabled) return;

        const scenes = getSceneInputs().map((el) => (el ? el.value.trim() : ''));
        if (!scenes.some(Boolean)) {
            App.toast.show('Hãy nhập lời thoại các cảnh trước khi sinh Prompt Google Flow!', 'warning');
            return;
        }
        const title = document.getElementById('vs-title')?.value.trim() || scenes.find(Boolean)?.slice(0, 60) || '';
        const tone = document.getElementById('vs-tone')?.value || 'viral';
        const consistencyBible = document.getElementById('vs-flow-bible')?.value.trim() || '';

        btn.disabled = true;
        const prevHtml = btn.innerHTML;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang viết ${scenes.length} Prompt Veo...</span>`;

        if (flowPromptAbortController) flowPromptAbortController.abort();
        flowPromptAbortController = new AbortController();

        try {
            const items = await App.geminiApi.generateGoogleFlowPrompts({
                title,
                scenes,
                consistencyBible,
                tone,
                signal: flowPromptAbortController.signal
            });
            syncFlowSlotsLength(scenes.length);
            items.forEach((item, idx) => {
                if (!flowSceneSlots[idx]) return;
                flowSceneSlots[idx].prompt = item?.veoPrompt || '';
                flowSceneSlots[idx].cameraMove = item?.cameraMove || '';
                flowSceneSlots[idx].durationHint = item?.durationHint || '';
            });
            renderFlowBridgeList();
            App.toast.show(`Đã sinh ${items.length} Prompt chuẩn Google Flow (Veo 3.1)! Bấm Copy để tạo clip trên Flow.`);
        } catch (err) {
            if (err.name === 'AbortError') return;
            if (err.code === 'INVALID_API_KEY') {
                App.toast.show(err.message, 'warning', {
                    actionLabel: 'Cài Key',
                    onAction: () => App.modals.openSettingsModal()
                });
            } else {
                App.toast.show(err.message || 'Không thể sinh Prompt Google Flow lúc này.', 'error');
            }
        } finally {
            btn.disabled = false;
            btn.innerHTML = prevHtml;
            flowPromptAbortController = null;
        }
    }

    async function handleCopyAllFlowPrompts() {
        const inputs = getSceneInputs();
        syncFlowSlotsLength(inputs.length);
        const blocks = flowSceneSlots
            .map((slot, idx) => {
                const p = String(slot?.prompt || '').trim();
                if (!p) return '';
                const line = String(inputs[idx]?.value || '').trim();
                return `--- CẢNH ${idx + 1}${line ? `: ${line}` : ''} ---\n${p}`;
            })
            .filter(Boolean);

        if (blocks.length === 0) {
            App.toast.show('Chưa có Prompt nào. Hãy bấm "Sinh Prompt Veo cho từng cảnh" trước!', 'info');
            return;
        }
        const ok = await copyToClipboard(blocks.join('\n\n'));
        App.toast.show(ok ? `Đã copy ${blocks.length} Prompt Google Flow vào bộ nhớ tạm!` : 'Không thể tự động copy, hãy bôi đen copy thủ công.', ok ? 'success' : 'warning');
    }

    async function handleEnhanceStorytelling() {
        const btn = document.getElementById('btn-rewrite-story');
        if (!btn || btn.disabled) return;

        const title = document.getElementById('vs-title')?.value.trim() || '';
        const tone = document.getElementById('vs-tone')?.value || 'viral';
        const targetCount = parseInt(document.getElementById('vs-target-scenes')?.value || '8', 10) || 8;
        const draftLines = getSceneInputs().map((el) => (el ? el.value.trim() : '')).filter(Boolean);

        btn.disabled = true;
        const prevHtml = btn.innerHTML;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang viết ${targetCount} cảnh...</span>`;

        if (rewriteAbortController) rewriteAbortController.abort();
        rewriteAbortController = new AbortController();

        try {
            const rewritten = await App.geminiApi.enhanceStorytelling({
                title,
                draftLines,
                tone,
                targetCount,
                onProgress: (part, total) => {
                    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>Viết phần ${part}/${total}...</span>`;
                },
                signal: rewriteAbortController.signal
            });

            renderSceneInputs(rewritten);
            App.toast.show(`Đã nâng cấp thành ${rewritten.length} cảnh lời thoại kể chuyện cực cuốn!`);
        } catch (err) {
            if (err.name === 'AbortError') return;
            App.toast.show(err.message || 'Không thể viết lại lời thoại.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prevHtml;
            rewriteAbortController = null;
        }
    }

    async function handleImportContentTo2D(autoGenerate = false) {
        const rawInput = document.getElementById('vs-raw-content-input');
        const btnDump = document.getElementById('btn-dump-content-to-2d');
        const btnAuto = document.getElementById('btn-dump-and-generate-2d');
        const rawContent = rawInput?.value.trim() || '';
        if (!rawContent) {
            App.toast.show('Hãy dán content / kịch bản có sẵn vào ô trước nhé!', 'warning');
            rawInput?.focus();
            return;
        }

        const titleEl = document.getElementById('vs-title');
        const mode = document.getElementById('vs-import-mode')?.value || 'preserve';
        const visualStyle = document.getElementById('vs-visual-style')?.value || 'ai-layered-2d';

        if (btnDump) btnDump.disabled = true;
        if (btnAuto) btnAuto.disabled = true;
        const activeBtn = autoGenerate ? btnAuto : btnDump;
        const prevHtml = activeBtn ? activeBtn.innerHTML : '';
        if (activeBtn) {
            activeBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Đang tách nhịp &amp; đạo diễn 2D...';
        }

        if (importAbortController) importAbortController.abort();
        importAbortController = new AbortController();

        try {
            const caps = App.motionGraphics?.getCapabilities?.() || {};
            const result = await App.geminiApi.dumpContentTo2DScenes({
                rawContent,
                titleHint: titleEl?.value.trim() || '',
                mode,
                visualStyle,
                layouts: caps.layouts,
                backdrops: caps.backdrops,
                props: caps.props,
                actions: caps.actions,
                effects: caps.effects,
                casts: caps.casts,
                sfxList: caps.sfxList,
                screenTypes: caps.screenTypes,
                signal: importAbortController.signal
            });

            if (titleEl && result.title && !titleEl.value.trim()) {
                titleEl.value = result.title;
            } else if (titleEl && result.title && mode === 'polish') {
                titleEl.value = result.title;
            }

            if (Array.isArray(result.scenes) && result.scenes.length >= 2) {
                renderSceneInputs(result.scenes);
                lastChapterAudioMeta = [];
                cachedChapterAudios = [];
                document.getElementById('vs-import-content-panel')?.classList.add('hidden');
                App.toast.show(`Đã tách content thành ${result.scenes.length} nhịp cảnh 2D khớp giọng nói!`);
                if (autoGenerate) {
                    setTimeout(() => handleGenerateAssets(), 60);
                }
            }
        } catch (err) {
            if (err.name === 'AbortError') return;
            App.toast.show(err.message || 'Không thể phân tích content thành cảnh 2D.', 'error');
        } finally {
            if (btnDump) btnDump.disabled = false;
            if (btnAuto) btnAuto.disabled = false;
            if (activeBtn) activeBtn.innerHTML = prevHtml;
            importAbortController = null;
        }
    }

    function renderSafetyAuditReport(report) {
        const box = document.getElementById('vs-safety-report');
        const badge = document.getElementById('vs-safety-badge');
        const summary = document.getElementById('vs-safety-summary');
        const details = document.getElementById('vs-safety-details');
        const fixBtn = document.getElementById('btn-apply-safe-fix');
        if (!box || !badge || !summary || !details) return;

        box.classList.remove('hidden', 'bg-emerald-50', 'border-emerald-200', 'bg-amber-50', 'border-amber-200', 'bg-rose-50', 'border-rose-200', 'dark:bg-emerald-950/30', 'dark:bg-amber-950/30', 'dark:bg-rose-950/30');
        if (report.status === 'safe') {
            box.classList.add('bg-emerald-50', 'dark:bg-emerald-950/30', 'border-emerald-200');
            badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-600 text-white shrink-0';
            badge.textContent = `🟢 An toàn ${report.score}/100`;
        } else if (report.status === 'caution') {
            box.classList.add('bg-amber-50', 'dark:bg-amber-950/30', 'border-amber-200');
            badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-500 text-white shrink-0';
            badge.textContent = `🟡 Cần lưu ý ${report.score}/100`;
        } else {
            box.classList.add('bg-rose-50', 'dark:bg-rose-950/30', 'border-rose-200');
            badge.className = 'px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-600 text-white shrink-0';
            badge.textContent = `🔴 Rủi ro ${report.score}/100`;
        }

        summary.textContent = report.summary || '';
        const listItems = [];
        (report.flags || []).forEach((f) => listItems.push(`<li class="text-rose-700 dark:text-rose-300 font-semibold">⚠️ ${escapeHtml(f)}</li>`));
        (report.factCheckNotes || []).forEach((n) => listItems.push(`<li class="text-slate-700 dark:text-slate-300">🔍 ${escapeHtml(n)}</li>`));
        details.innerHTML = listItems.length > 0 ? listItems.join('') : '<li class="text-emerald-700 dark:text-emerald-300">✅ Nội dung đạt chuẩn cộng đồng Facebook Reels, TikTok &amp; YouTube Shorts.</li>';

        const currentScenes = getSceneInputs().map((el) => el.value.trim()).filter(Boolean);
        const hasImprovedDiff =
            Array.isArray(report.improvedScenes) &&
            report.improvedScenes.length === currentScenes.length &&
            report.improvedScenes.some((s, i) => s && s !== currentScenes[i]);

        pendingSafeFixScenes = hasImprovedDiff ? report.improvedScenes : null;
        if (fixBtn) fixBtn.classList.toggle('hidden', !hasImprovedDiff);
    }

    async function handleAuditContentSafety() {
        const btn = document.getElementById('btn-audit-content-safety');
        if (!btn || btn.disabled) return;

        const title = document.getElementById('vs-title')?.value.trim() || '';
        const scenes = getSceneInputs().map((el) => el.value.trim()).filter(Boolean);
        if (scenes.length === 0) {
            App.toast.show('Chưa có lời thoại nào để kiểm duyệt.', 'info');
            return;
        }

        btn.disabled = true;
        const prevHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang duyệt...</span>';

        if (auditAbortController) auditAbortController.abort();
        auditAbortController = new AbortController();

        try {
            const report = await App.geminiApi.auditScriptPolicyAndFacts({
                title,
                scenes,
                signal: auditAbortController.signal
            });
            renderSafetyAuditReport(report);
            App.toast.show(
                report.status === 'safe'
                    ? `Kiểm duyệt an toàn (${report.score}/100)!`
                    : `Phát hiện điểm cần lưu ý (${report.score}/100) — xem gợi ý sửa bên dưới.`,
                report.status === 'safe' ? 'success' : 'warning'
            );
        } catch (err) {
            if (err.name === 'AbortError') return;
            App.toast.show(err.message || 'Không thể kiểm duyệt lúc này.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = prevHtml;
            auditAbortController = null;
        }
    }

    function findClausePivotRatio(text) {
        const clean = String(text || '').trim();
        const words = clean.split(/\s+/).filter(Boolean);
        if (words.length < 4) return 0.52;
        // Locate natural Vietnamese clause break (punctuation or pivot conjunction)
        for (let i = 1; i < words.length - 1; i++) {
            if (/[,.;:—–]$/.test(words[i])) {
                return Math.max(0.30, Math.min(0.76, (i + 1) / words.length));
            }
        }
        const pivots = new Set(['mà', 'nhưng', 'rồi', 'thì', 'nên', 'vì', 'nếu', 'chứ', 'bảo']);
        for (let i = 2; i < words.length - 1; i++) {
            const w = words[i].toLowerCase().replace(/[^a-zà-ỹ]/gi, '');
            if (pivots.has(w)) {
                return Math.max(0.32, Math.min(0.75, i / words.length));
            }
        }
        return 0.52;
    }

    function buildSyncedCueSequence(flatBeats, aiStoryboard, videoTitle, visualStyle = 'motion') {
        const caps = App.motionGraphics?.getCapabilities?.() || {};
        const layouts = caps.layouts || [];
        const backdrops = caps.backdrops || [];
        const propNames = caps.props || [];
        const casts = caps.casts || [];
        const sfxNames = caps.sfxList || [];
        const screenTypes = caps.screenTypes || [];
        const diagramSet = new Set(caps.diagramLayouts || ['balance-scale', 'bar-compare', 'savings-jar-growth', 'calendar-alert', 'tech-formula-steps', 'journey-route', 'checklist-trio']);
        const recentLayouts = [];
        const recentBackdrops = [];
        const recentProps = [];
        const recentCasts = [];
        let diagramUsedCount = 0;

        return flatBeats.map((beat, idx) => {
            const localCue = App.motionGraphics
                ? App.motionGraphics.analyzeSceneVisualCue(
                      beat.text,
                      idx,
                      videoTitle,
                      {
                          prevLayout: recentLayouts[0] || '',
                          prevBackdrop: recentBackdrops[0] || '',
                          prevProp: recentProps[0] || '',
                          prevCast: recentCasts[0] || '',
                          recentLayouts,
                          recentBackdrops,
                          recentProps
                      },
                      visualStyle
                  )
                : {
                      layout: 'character-action',
                      backdrop: 'studio-focus',
                      cast: 'narrator',
                      action: 'pointing',
                      screenType: 'chat_msg',
                      effect: 'sparkles',
                      sfx: 'none',
                      props: ['lightbulb'],
                      characterMood: 'happy',
                      crossOut: false,
                      sceneText: beat.text,
                      videoTitle
                  };

            const aiItem = Array.isArray(aiStoryboard) ? aiStoryboard[idx] : null;
            let finalCue = localCue;

            if (aiItem && layouts.includes(aiItem.layout)) {
                let lay = aiItem.layout;
                // Cap repetitive diagram layouts and enforce 3-scene anti-repetition camera variety
                if (diagramSet.has(lay) && (diagramUsedCount >= 3 || recentLayouts.some((r) => diagramSet.has(r)))) {
                    const storyPool = layouts.filter((l) => !diagramSet.has(l) && !recentLayouts.includes(l));
                    if (storyPool.length > 0) lay = storyPool[idx % storyPool.length];
                }
                if (recentLayouts.includes(lay)) {
                    if (localCue.layout && !recentLayouts.includes(localCue.layout) && (!diagramSet.has(localCue.layout) || diagramUsedCount < 3)) {
                        lay = localCue.layout;
                    } else if (layouts.length > 1) {
                        const freshAlts = layouts.filter((l) => !recentLayouts.includes(l) && (!diagramSet.has(l) || diagramUsedCount < 3));
                        const fallbackAlts = layouts.filter((l) => l !== recentLayouts[0]);
                        const pool = freshAlts.length > 0 ? freshAlts : fallbackAlts;
                        if (pool.length > 0) lay = pool[(idx * 3 + 1) % pool.length];
                    }
                }
                if (diagramSet.has(lay)) diagramUsedCount++;

                let bd = backdrops.includes(aiItem.backdrop) ? aiItem.backdrop : localCue.backdrop;
                if (recentBackdrops.includes(bd) && backdrops.length > 1) {
                    if (localCue.backdrop && !recentBackdrops.includes(localCue.backdrop)) {
                        bd = localCue.backdrop;
                    } else {
                        const allowedBgs = backdrops.filter((b) => !recentBackdrops.includes(b));
                        if (allowedBgs.length > 0) bd = allowedBgs[idx % allowedBgs.length];
                    }
                }

                let cast = casts.includes(aiItem.cast) ? aiItem.cast : (localCue.cast || 'narrator');
                if (recentCasts.includes(cast) && casts.length > 1) {
                    const altCasts = casts.filter((c) => !recentCasts.includes(c));
                    if (altCasts.length > 0) cast = altCasts[idx % altCasts.length];
                }

                const combinedProps = [...new Set([
                    ...(Array.isArray(aiItem.props) ? aiItem.props : []),
                    ...(Array.isArray(localCue.props) ? localCue.props : [])
                ])].filter((p) => propNames.includes(p));
                let chosenProps = combinedProps.length > 0 ? combinedProps : ['lightbulb'];
                if (chosenProps.length > 1 && recentProps.includes(chosenProps[0])) {
                    const freshProp = chosenProps.find((p) => !recentProps.includes(p)) || chosenProps.find((p) => p !== recentProps[0]);
                    if (freshProp) {
                        chosenProps = [freshProp, ...chosenProps.filter((p) => p !== freshProp)];
                    }
                }
                chosenProps = chosenProps.slice(0, 3);

                const sfx = sfxNames.includes(aiItem.sfx) ? aiItem.sfx : (localCue.sfx || 'none');
                const screenType = screenTypes.includes(aiItem.screenType) ? aiItem.screenType : (localCue.screenType || 'chat_msg');

                finalCue = {
                    layout: lay,
                    backdrop: bd,
                    palette: aiItem.palette || localCue.palette,
                    castProfile: aiItem.castProfile || localCue.castProfile,
                    artTheme: aiItem.artTheme || localCue.artTheme,
                    world3d: aiItem.world3d || null,
                    transition: ['diagonal-wipe', 'zoom-blur'].includes(aiItem.transition) ? aiItem.transition : (localCue.transition || 'cut'),
                    cast,
                    action: aiItem.action || localCue.action,
                    stage2Action: aiItem.stage2Action || '',
                    screenType,
                    phase2Effect: aiItem.phase2Effect || localCue.phase2Effect || 'none',
                    visualSubject: aiItem.visualSubject || '',
                    roleTag: String(aiItem.roleTag || '').trim().slice(0, 22),
                    focusTag: String(aiItem.focusTag || '').trim().slice(0, 20),
                    diagramData: {
                        leftLabel: String(aiItem.diagramData?.leftLabel || localCue.diagramData?.leftLabel || '').trim().slice(0, 16),
                        rightLabel: String(aiItem.diagramData?.rightLabel || localCue.diagramData?.rightLabel || '').trim().slice(0, 16),
                        badgeA: String(aiItem.diagramData?.badgeA || localCue.diagramData?.badgeA || '').trim().slice(0, 16),
                        badgeB: String(aiItem.diagramData?.badgeB || localCue.diagramData?.badgeB || '').trim().slice(0, 16),
                        highlightNum: String(aiItem.diagramData?.highlightNum || localCue.diagramData?.highlightNum || '').trim().slice(0, 16)
                    },
                    effect: aiItem.effect || localCue.effect,
                    sfx,
                    props: chosenProps,
                    characterMood: aiItem.characterMood || localCue.characterMood,
                    stage2Mood: aiItem.stage2Mood || '',
                    crossOut: Boolean(aiItem.crossOut),
                    sceneText: beat.text,
                    videoTitle
                };
            }

            recentLayouts.unshift(finalCue.layout);
            if (recentLayouts.length > 3) recentLayouts.pop();
            recentBackdrops.unshift(finalCue.backdrop);
            if (recentBackdrops.length > 2) recentBackdrops.pop();
            if (finalCue.props?.[0]) {
                recentProps.unshift(finalCue.props[0]);
                if (recentProps.length > 2) recentProps.pop();
            }
            if (finalCue.cast) {
                recentCasts.unshift(finalCue.cast);
                if (recentCasts.length > 2) recentCasts.pop();
            }
            return finalCue;
        });
    }

    function setCancelGenVisible(show) {
        document.getElementById('btn-cancel-ai-gen')?.classList.toggle('hidden', !show);
    }

    async function handleGenerateAssets() {
        const btn = document.getElementById('btn-generate-ai-assets');
        if (!btn || btn.disabled) return;

        const prevBtnHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin shrink-0"></i><span class="truncate">Đang dựng Video &amp; AI...</span>';
        syncStudioActionButtons({ exportReady: false, generateBusy: true });

        App.mediaEngine.stopPlayback();
        revokeLastExport();

        if (generationAbortController) generationAbortController.abort();
        generationAbortController = new AbortController();
        const signal = generationAbortController.signal;
        setCancelGenVisible(true);

        const texts = getSceneInputs()
            .map((el) => (el ? el.value.trim() : ''))
            .filter(Boolean);
        if (texts.length === 0) {
            App.toast.show('Hãy nhập từ khóa để AI tạo kịch bản hoặc nhập ít nhất 1 câu lời thoại!', 'warning');
            setCancelGenVisible(false);
            btn.disabled = false;
            btn.innerHTML = prevBtnHtml;
            generationAbortController = null;
            return;
        }
        const videoTitle = document.getElementById('vs-title')?.value.trim() || texts[0].slice(0, 60);

        // Fast zero-latency deterministic policy/anti-misinfo pre-scan
        const preScan = App.geminiApi?.quickLocalPolicyScan?.([videoTitle, ...texts].join('\n'));
        if (preScan && preScan.flags.length > 0) {
            renderSafetyAuditReport({
                status: preScan.status,
                score: preScan.status === 'risk' ? 52 : 74,
                summary: 'Cảnh báo nhanh trước khi dựng video: có cụm từ dễ vi phạm chính sách hoặc phóng đại.',
                flags: preScan.flags,
                factCheckNotes: ['Bấm "Duyệt chính sách" để AI đề xuất câu chữ an toàn hơn nếu cần.'],
                improvedScenes: texts
            });
        }

        const chapterCount = texts.length;
        const voiceName = document.getElementById('vs-voice')?.value || 'Aoede';
        const ttsEngine = document.getElementById('vs-tts-engine')?.value || 'tts-lite';
        const speedRate = parseFloat(document.getElementById('vs-speed')?.value || '1.0') || 1.0;
        const bgmStyle = document.getElementById('vs-bgm')?.value || 'upbeat';
        const visualStyle = document.getElementById('vs-visual-style')?.value || 'ai-layered-2d';
        const showSubtitles = document.getElementById('vs-subtitles')?.value === 'on';
        const scenePacing = document.getElementById('vs-scene-pacing')?.value || 'balanced';
        const imageSourceMode = document.getElementById('vs-image-source')?.value || 'stock';
        const hasApiKey = Boolean((App.store.getState().apiKey || '').trim());
        if (!hasApiKey) {
            App.toast.show('Vui lòng nhập Gemini API Key để AI tạo giọng đọc & dựng video thật (không dùng dữ liệu mẫu).', 'warning', {
                actionLabel: 'Cài Key',
                onAction: () => App.modals.openSettingsModal()
            });
            setCancelGenVisible(false);
            btn.disabled = false;
            btn.innerHTML = prevBtnHtml;
            generationAbortController = null;
            return;
        }

        const audioCtx = App.mediaEngine.unlockAudioSync();
        isSeeking = false;

        try {
            // 1. Expand narration chapters into audio-locked scenes
            // Keep 1:1 scene correspondence by default ('balanced' when >=4 scenes exist) so every pause boundary matches TTS 100%,
            // while inside each beat our 2-phase speechPivot engine animates stage 1 -> stage 2 seamlessly!
            const chapterBeatTexts = texts.map((t) => {
                const wc = String(t || '').split(/\s+/).filter(Boolean).length;
                if (scenePacing === 'standard') return [t];
                if (scenePacing === 'dynamic') return splitTextIntoVisualBeats(t, chapterCount >= 10 ? 2 : 3);
                return chapterCount < 4 && wc >= 18 ? splitTextIntoVisualBeats(t, 2) : [t];
            });
            const flatBeats = [];
            chapterBeatTexts.forEach((beatList, chapterIdx) => {
                beatList.forEach((beatText, beatInChapter) => {
                    flatBeats.push({
                        beatIdx: flatBeats.length,
                        chapterIdx,
                        beatInChapter,
                        text: beatText
                    });
                });
            });

            updateStudioProgress(
                10,
                hasApiKey
                    ? `Đang đạo diễn ${flatBeats.length} nhịp cảnh 2D khớp từng câu nói & kết nối giọng AI...`
                    : `Đang chuẩn bị ${flatBeats.length} nhịp chuyển cảnh đa dạng...`
            );

            // Launch 1 Free Gemini AI Storyboard Director call in parallel with TTS
            let backgroundFatalErr = null;
            const storyboardPromise =
                hasApiKey &&
                (visualStyle === 'ai-layered-2d' ||
                    visualStyle === '3d-cinema' ||
                    visualStyle === 'rough-sketch' ||
                    visualStyle === 'motion' ||
                    visualStyle === 'ui-motion' ||
                    visualStyle === 'photo' ||
                    visualStyle === 'ai-cartoon')
                    ? (() => {
                          const caps = App.motionGraphics?.getCapabilities?.() || {};
                          return App.geminiApi.generateMultiBeatStoryboard({
                              title: videoTitle,
                              beatTexts: flatBeats.map((b) => b.text),
                              layouts: caps.layouts,
                              backdrops: caps.backdrops,
                              props: caps.props,
                              actions: caps.actions,
                              effects: caps.effects,
                              casts: caps.casts,
                              sfxList: caps.sfxList,
                              screenTypes: caps.screenTypes,
                              visualStyle: visualStyle === 'ai-cartoon' ? 'motion' : visualStyle,
                              signal
                          });
                      })().catch((sbErr) => {
                          if (sbErr?.name === 'AbortError' || sbErr?.code === 'INVALID_API_KEY') {
                              backgroundFatalErr = sbErr;
                              return null;
                          }
                          console.warn('Storyboard fallback:', sbErr?.message);
                          return null;
                      })
                    : Promise.resolve(null);

            const needAiImagePrompts =
                hasApiKey &&
                (visualStyle === 'ai-image' ||
                    visualStyle === 'ai-cartoon' ||
                    ((visualStyle === 'real-cinema' || visualStyle === 'photo') && imageSourceMode !== 'stock') ||
                    (visualStyle === 'google-flow' &&
                        flatBeats.some((b) => {
                            const slot = flowSceneSlots[b.chapterIdx];
                            return !slot?.videoEl && !slot?.imageObj && !String(slot?.prompt || '').trim();
                        })));
            const visualPromptsPromise = needAiImagePrompts
                ? (visualStyle === 'ai-cartoon'
                      ? storyboardPromise.then((sb) =>
                            signal.aborted
                                ? null
                                : App.geminiApi.generateCartoonVisualPrompts({
                                      title: videoTitle,
                                      beatTexts: flatBeats.map((b) => b.text),
                                      storyboard: sb,
                                      signal
                                  })
                        )
                      : App.geminiApi.generateRealisticVisualPrompts({
                            title: videoTitle,
                            sceneTexts: visualStyle === 'ai-image' ? flatBeats.map((b) => b.text) : texts,
                            signal
                        })
                  ).catch((vpErr) => {
                      if (vpErr?.name === 'AbortError' || vpErr?.code === 'INVALID_API_KEY') {
                          if (!backgroundFatalErr) backgroundFatalErr = vpErr;
                          return null;
                      }
                      console.warn('Visual prompt fallback:', vpErr?.message);
                      return flatBeats.map((b, idx) => `${videoTitle} - ${idx + 1}: ${b.text}`);
                  })
                : Promise.resolve(
                      (visualStyle === 'ai-image' || visualStyle === 'ai-cartoon' ? flatBeats.map((b) => b.text) : texts).map(
                          (t, idx) => `${videoTitle} - ${idx + 1}: ${t}`
                      )
                  );

            const isLiveEngine = ttsEngine === 'live-3.8' || ttsEngine === 'live-3-flash';
            const liveModelId = ttsEngine === 'live-3-flash' ? App.CONFIG.MODELS.LIVE_3_FLASH : App.CONFIG.MODELS.LIVE_38;
            const restTtsModelId = ttsEngine === 'tts-pro' ? App.CONFIG.MODELS.TTS_PRO : App.CONFIG.MODELS.TTS;

            updateStudioProgress(
                22,
                isLiveEngine
                    ? `Đang đọc giọng Gemini Live Free cho ${flatBeats.length} nhịp cảnh...`
                    : `Đang tạo giọng đọc AI cho ${flatBeats.length} nhịp cảnh...`
            );

            const totalBeats = flatBeats.length;
            const flatAudioSlices = new Array(totalBeats).fill(null);
            const beatHasRealTts = new Array(totalBeats).fill(false);
            let usedSingleStreamAudio = false;
            let lastTtsError = '';

            // Reset per-beat audio cache whenever voice/engine changes so two different sessions' voices never mix
            const currentVoiceSessionKey = `${ttsEngine}|${voiceName}|${hashString(videoTitle)}`;
            if (lastVoiceSessionKey && lastVoiceSessionKey !== currentVoiceSessionKey) {
                beatAudioCache.clear();
            }
            lastVoiceSessionKey = currentVoiceSessionKey;

            const chapterBeatOffsets = [];
            {
                let accOffset = 0;
                for (let c = 0; c < chapterCount; c++) {
                    const cnt = chapterBeatTexts[c].length;
                    chapterBeatOffsets.push({ start: accOffset, count: cnt });
                    accOffset += cnt;
                }
            }

            const chapterAlreadyHasVoice = (cIdx) => {
                const seg = chapterBeatOffsets[cIdx];
                if (!seg || seg.count === 0) return false;
                for (let k = 0; k < seg.count; k++) {
                    if (!beatHasRealTts[seg.start + k]) return false;
                }
                return true;
            };

            const assignChapterBufferToBeats = (cIdx, chBuf, hasReal) => {
                const seg = chapterBeatOffsets[cIdx] || { start: 0, count: 0 };
                const sliced = App.mediaEngine.splitAudioBufferIntoBeats(chBuf, chapterBeatTexts[cIdx], audioCtx);
                for (let b = 0; b < seg.count; b++) {
                    const targetIdx = seg.start + b;
                    flatAudioSlices[targetIdx] = sliced[b] || App.mediaEngine.createSilentBuffer(audioCtx, flatBeats[targetIdx].text);
                    beatHasRealTts[targetIdx] = hasReal;
                }
            };

            const runUnifiedChunkedRestTts = async (beatTextsForTts) => {
                if (typeof App.geminiApi.fetchCombinedTtsChunks === 'function') {
                    const chunkedRes = await App.geminiApi.fetchCombinedTtsChunks({
                        texts: beatTextsForTts,
                        voiceName,
                        ttsModel: restTtsModelId,
                        signal,
                        onProgress: (chunkNo, totalChunks) => {
                            const pct = 24 + Math.round(((chunkNo - 1) / Math.max(1, totalChunks)) * 34);
                            updateStudioProgress(pct, `Đang thu âm giọng AI chặng ${chunkNo}/${totalChunks} (${totalBeats} nhịp cảnh)...`);
                        }
                    });
                    let filledAny = false;
                    for (const ch of chunkedRes.chunks || []) {
                        if (!ch.buffer) continue;
                        const rateMatch = String(ch.mimeType || '').match(/rate=(\d+)/i);
                        const parsedRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                        const decodedChunk = await App.mediaEngine.decodeTtsToAudioBuffer(ch.buffer, audioCtx, parsedRate || 24000);
                        if (decodedChunk && decodedChunk.duration >= Math.max(0.35, ch.texts.length * 0.18)) {
                            const beatTracks = App.mediaEngine.splitAudioBufferIntoBeats(decodedChunk, ch.texts, audioCtx);
                            for (let k = 0; k < ch.texts.length; k++) {
                                const bIdx = ch.startIdx + k;
                                flatAudioSlices[bIdx] = beatTracks[k] || App.mediaEngine.createSilentBuffer(audioCtx, flatBeats[bIdx].text);
                                beatHasRealTts[bIdx] = true;
                            }
                            filledAny = true;
                        }
                    }
                    if (chunkedRes?.errorReason) lastTtsError = chunkedRes.errorReason;
                    return filledAny && beatHasRealTts.every(Boolean);
                }

                const batchRes = await App.geminiApi.fetchCombinedTtsPcm({
                    texts: beatTextsForTts,
                    voiceName,
                    ttsModel: restTtsModelId,
                    signal
                });
                if (batchRes?.buffer) {
                    const rateMatch = String(batchRes.mimeType || '').match(/rate=(\d+)/i);
                    const parsedRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                    const decodedAll = await App.mediaEngine.decodeTtsToAudioBuffer(batchRes.buffer, audioCtx, parsedRate || 24000);
                    if (decodedAll && decodedAll.duration >= Math.max(0.8, totalBeats * 0.45)) {
                        const beatTracks = App.mediaEngine.splitAudioBufferIntoBeats(decodedAll, beatTextsForTts, audioCtx);
                        for (let b = 0; b < totalBeats; b++) {
                            flatAudioSlices[b] = beatTracks[b] || App.mediaEngine.createSilentBuffer(audioCtx, flatBeats[b].text);
                            beatHasRealTts[b] = true;
                        }
                        return true;
                    }
                }
                if (batchRes?.errorReason) lastTtsError = batchRes.errorReason;
                return false;
            };

            if (!hasApiKey) {
                lastTtsError = 'Chưa nhập Gemini API Key';
                for (let c = 0; c < chapterCount; c++) {
                    assignChapterBufferToBeats(c, App.mediaEngine.createSilentBuffer(audioCtx, texts[c]), false);
                }
            } else if (!isLiveEngine) {
                // PATH A (Default): Cohesive chunked REST TTS -> ZERO voice drift even on 3-5 minute scripts!
                const beatTextsForTts = flatBeats.map((b) => b.text);
                usedSingleStreamAudio = await runUnifiedChunkedRestTts(beatTextsForTts);
            }

            // PATH B: Fill ONLY missing chapters cleanly (NEVER overwrite beats that already got real TTS audio!)
            const anyMissingVoice = beatHasRealTts.some((v) => !v);
            if (hasApiKey && anyMissingVoice) {
                const chapterAudios = new Array(chapterCount).fill(null);
                const chapterHasRealTts = Array.from({ length: chapterCount }, (_, cIdx) => chapterAlreadyHasVoice(cIdx));

                if (isLiveEngine) {
                    // Generate 1 Live turn per missing FULL chapter
                    for (let liveAttempt = 0; liveAttempt < 2; liveAttempt++) {
                        const pendingChapterIdx = [];
                        for (let c = 0; c < chapterCount; c++) {
                            if (!chapterHasRealTts[c]) pendingChapterIdx.push(c);
                        }
                        if (pendingChapterIdx.length === 0) break;
                        try {
                            let doneChapters = chapterCount - pendingChapterIdx.length;
                            const liveRes = await App.geminiApi.fetchBatchLiveTtsPcm({
                                texts: pendingChapterIdx.map((c) => texts[c]),
                                voiceName,
                                model: liveModelId,
                                signal,
                                onSceneDone: () => {
                                    doneChapters++;
                                    const pct = 24 + Math.round((doneChapters / chapterCount) * 36);
                                    updateStudioProgress(pct, `Đang thu giọng Gemini Live câu ${doneChapters}/${chapterCount}...`);
                                }
                            });
                            for (let m = 0; m < pendingChapterIdx.length; m++) {
                                const cIdx = pendingChapterIdx[m];
                                if (liveRes.buffers[m]) {
                                    const mime = liveRes.mimeTypes?.[m] || 'audio/pcm;rate=24000';
                                    const rateMatch = String(mime).match(/rate=(\d+)/i);
                                    const parsedRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                                    const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(liveRes.buffers[m], audioCtx, parsedRate || 24000);
                                    if (decoded && decoded.duration >= 0.3) {
                                        chapterAudios[cIdx] = decoded;
                                        chapterHasRealTts[cIdx] = true;
                                    }
                                }
                            }
                            if (liveRes.errorReason) lastTtsError = liveRes.errorReason;
                        } catch (liveErr) {
                            if (liveErr.name === 'AbortError') throw liveErr;
                            lastTtsError = liveErr.message || 'Live API không phản hồi';
                            console.warn(`Live API attempt ${liveAttempt + 1} warning:`, lastTtsError);
                        }
                    }
                }

                // Recover any still-missing chapters via REST per-chapter (preserving every chapter that already succeeded!)
                const liveSuccessCount = chapterHasRealTts.filter(Boolean).length;
                if (liveSuccessCount < chapterCount) {
                    if (isLiveEngine && liveSuccessCount === 0) {
                        usedSingleStreamAudio = await runUnifiedChunkedRestTts(flatBeats.map((b) => b.text));
                        if (usedSingleStreamAudio) {
                            for (let c = 0; c < chapterCount; c++) chapterHasRealTts[c] = true;
                        }
                    }

                    if (!usedSingleStreamAudio) {
                        const fallbackIndices = [];
                        for (let c = 0; c < chapterCount; c++) {
                            if (!chapterHasRealTts[c] && !chapterAlreadyHasVoice(c)) fallbackIndices.push(c);
                        }
                        for (let fPos = 0; fPos < fallbackIndices.length; fPos++) {
                            const cIdx = fallbackIndices[fPos];
                            const chapterText = texts[cIdx];
                            const textVoiceSig = hashString(`${chapterText}|${voiceName}|${ttsEngine}`);
                            const prevMeta = lastChapterAudioMeta[cIdx];
                            if (prevMeta && prevMeta.hasRealTts && prevMeta.textVoiceSig === textVoiceSig && cachedChapterAudios[cIdx]) {
                                chapterAudios[cIdx] = cachedChapterAudios[cIdx];
                                chapterHasRealTts[cIdx] = true;
                                continue;
                            }
                            if (fPos > 0) await App.utils.sleep(650, signal);
                            const ttsRes = await App.geminiApi.fetchSceneTtsPcm({
                                text: chapterText,
                                voiceName,
                                ttsModel: restTtsModelId,
                                signal
                            });
                            if (ttsRes.buffer) {
                                const rateMatch = String(ttsRes.mimeType || '').match(/rate=(\d+)/i);
                                const parsedRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                                const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(ttsRes.buffer, audioCtx, parsedRate || 24000);
                                if (decoded) {
                                    chapterAudios[cIdx] = decoded;
                                    chapterHasRealTts[cIdx] = true;
                                    lastChapterAudioMeta[cIdx] = { textVoiceSig, hasRealTts: true };
                                    cachedChapterAudios[cIdx] = decoded;
                                    continue;
                                }
                            }
                            if (ttsRes.errorReason && !lastTtsError) lastTtsError = ttsRes.errorReason;
                        }

                        // Last-mile safety net: fill any remaining missing chapters via Live WebSocket (unlimited RPD)
                        const remainingIdx = fallbackIndices.filter((cIdx) => !chapterHasRealTts[cIdx] && !chapterAlreadyHasVoice(cIdx));
                        if (remainingIdx.length > 0 && typeof global.WebSocket === 'function' && typeof App.geminiApi.fetchBatchLiveTtsPcm === 'function') {
                            try {
                                const rescueRes = await App.geminiApi.fetchBatchLiveTtsPcm({
                                    texts: remainingIdx.map((cIdx) => texts[cIdx]),
                                    voiceName,
                                    model: liveModelId,
                                    signal
                                });
                                for (let r = 0; r < remainingIdx.length; r++) {
                                    const cIdx = remainingIdx[r];
                                    if (rescueRes.buffers?.[r]) {
                                        const mime = rescueRes.mimeTypes?.[r] || 'audio/pcm;rate=24000';
                                        const rateMatch = String(mime).match(/rate=(\d+)/i);
                                        const parsedRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                                        const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(rescueRes.buffers[r], audioCtx, parsedRate || 24000);
                                        if (decoded && decoded.duration >= 0.3) {
                                            chapterAudios[cIdx] = decoded;
                                            chapterHasRealTts[cIdx] = true;
                                        }
                                    }
                                }
                            } catch (rescueErr) {
                                if (rescueErr?.name === 'AbortError') throw rescueErr;
                            }
                        }
                    }
                }

                if (!usedSingleStreamAudio) {
                    for (let c = 0; c < chapterCount; c++) {
                        // CRITICAL: never overwrite beats that already obtained valid audio in Path A!
                        if (chapterAlreadyHasVoice(c) && !chapterAudios[c]) continue;
                        const buf = chapterAudios[c] || App.mediaEngine.createSilentBuffer(audioCtx, texts[c]);
                        assignChapterBufferToBeats(c, buf, Boolean(chapterHasRealTts[c]));
                    }
                }
            }

            const storyTone = document.getElementById('vs-tone')?.value || 'viral';
            const socialCaptionPromise = hasApiKey
                ? App.geminiApi
                      .generateSocialCaption({
                          title: videoTitle,
                          scenes: texts,
                          tone: storyTone,
                          existingHashtags: currentTopicHashtags,
                          signal
                      })
                      .catch(() => ({
                          caption: '',
                          hashtags: currentTopicHashtags || '',
                          fullPost: currentTopicHashtags || ''
                      }))
                : Promise.resolve({
                      caption: '',
                      hashtags: currentTopicHashtags || '',
                      fullPost: currentTopicHashtags || ''
                  });

            const [aiStoryboard, visualPrompts] = await Promise.all([storyboardPromise, visualPromptsPromise]);
            if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
            if (backgroundFatalErr) throw backgroundFatalErr;
            const motionCues = buildSyncedCueSequence(flatBeats, aiStoryboard, videoTitle, visualStyle);

            const sceneImageObjs = new Array(flatBeats.length).fill(null);
            const sceneVideoEls = new Array(flatBeats.length).fill(null);
            const sceneCustomHeroImgs = new Array(flatBeats.length).fill(null);
            const sceneCustomPhase2Imgs = new Array(flatBeats.length).fill(null);
            const sceneLayeredData = new Array(flatBeats.length).fill(null);
            const sceneStyleOverrides = new Array(flatBeats.length).fill(visualStyle);
            const artThemePool = App.motionGraphics?.getCapabilities?.()?.artThemes || ['comic-pop', 'bauhaus-geo', 'paper-cutout', 'neon-grid', 'editorial-zine'];
            const videoArtTheme = artThemePool[hashString(`${videoTitle}|${storyTone}`) % artThemePool.length];
            const loadSvgBatchIntoIndices = async (targetIndices, svgUrls) => {
                await Promise.all(
                    targetIndices.map(async (targetIdx, pos) => {
                        const url = svgUrls[pos];
                        if (!url) return;
                        try {
                            sceneImageObjs[targetIdx] = await App.mediaEngine.loadImageFromUrl(url);
                            sceneStyleOverrides[targetIdx] = 'ai-svg';
                        } catch (_) {
                            sceneImageObjs[targetIdx] = null;
                        }
                    })
                );
            };

            if (visualStyle === '3d-cinema') {
                updateStudioProgress(58, 'Đang khởi động Studio 3D WebGL (Three.js + Three-VRM) & dựng cảnh 3D...');
                const ready3d = App.stage3d ? await App.stage3d.ensureReady() : false;
                if (!ready3d) {
                    flatBeats.forEach((_, idx) => {
                        sceneStyleOverrides[idx] = 'motion';
                    });
                    App.toast.show(
                        App.stage3d?.getStatus?.().error || 'Trình duyệt/mạng chưa nạp được Three.js 3D → tự động chuyển sang Hoạt Hình 2D.',
                        'warning',
                        { duration: 5500 }
                    );
                } else if (hasApiKey && typeof App.geminiApi.generateCustomPropSvgs === 'function') {
                    updateStudioProgress(66, `AI đang vẽ màn hình Hologram 2 pha cho ${flatBeats.length} cảnh 3D...`);
                    try {
                        const customPropSvgs = await App.geminiApi.generateCustomPropSvgs({
                            title: videoTitle,
                            beats: flatBeats,
                            storyboard: aiStoryboard,
                            signal
                        });
                        if (Array.isArray(customPropSvgs)) {
                            await Promise.all(
                                customPropSvgs.map(async (item, idx) => {
                                    if (!item) return;
                                    const url1 = typeof item === 'string' ? item : item.stage1Url;
                                    const url2 = typeof item === 'object' && item ? item.stage2Url : '';
                                    if (url1) {
                                        try { sceneCustomHeroImgs[idx] = await App.mediaEngine.loadImageFromUrl(url1); } catch (_) {}
                                    }
                                    if (url2) {
                                        try { sceneCustomPhase2Imgs[idx] = await App.mediaEngine.loadImageFromUrl(url2); } catch (_) {}
                                    }
                                })
                            );
                        }
                    } catch (prop3dErr) {
                        if (prop3dErr.name === 'AbortError' || prop3dErr.code === 'INVALID_API_KEY') throw prop3dErr;
                    }
                }
                updateStudioProgress(88, `Sân khấu 3D cho ${flatBeats.length} phân cảnh khớp giọng nói đã sẵn sàng!`);
            } else if (visualStyle === 'ai-layered-2d') {
                updateStudioProgress(60, `AI đang tự sáng tác thế giới hoạt hình 2D đa lớp riêng cho ${flatBeats.length} cảnh...`);
                const layeredSpecs = await App.geminiApi.generateLayeredAiScenes({
                    title: videoTitle,
                    beats: flatBeats.map((b) => b.text),
                    tone: storyTone,
                    signal,
                    onProgress: (done, total) => {
                        const pct = 60 + Math.round((done / Math.max(1, total)) * 32);
                        updateStudioProgress(pct, `AI đang vẽ bối cảnh & chuyển động riêng cảnh ${done}/${total}...`);
                    }
                });

                const missedIdx = [];
                const compPool = ['center-stage', 'split-diagonal', 'closeup-low', 'top-down-orbit', 'comic-panel', 'minimal-panoramic'];
                const usedRecentComps = [];
                await Promise.all(
                    flatBeats.map(async (_, idx) => {
                        const spec = Array.isArray(layeredSpecs) ? layeredSpecs[idx] : null;
                        if (!spec || (!spec.bgUrl && !spec.heroUrl)) {
                            sceneStyleOverrides[idx] = 'motion';
                            missedIdx.push(idx);
                            return;
                        }
                        const safeLoad = async (url) => {
                            if (!url) return null;
                            try {
                                return await App.mediaEngine.loadImageFromUrl(url);
                            } catch (_) {
                                return null;
                            }
                        };
                        const [bgImg, heroImg, stage2Img] = await Promise.all([
                            safeLoad(spec.bgUrl),
                            safeLoad(spec.heroUrl),
                            safeLoad(spec.stage2Url)
                        ]);
                        if (!bgImg && !heroImg) {
                            sceneStyleOverrides[idx] = 'motion';
                            missedIdx.push(idx);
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

                // Upgrade any fallback scene with bespoke 2-stage AI SVG props so NO scene shows plain template stickers!
                const aiOkCountFirstWave = sceneLayeredData.filter(Boolean).length;
                if (missedIdx.length > 0 && missedIdx.length <= 6 && aiOkCountFirstWave > 0 && hasApiKey && typeof App.geminiApi.generateCustomPropSvgs === 'function') {
                    try {
                        const patchSvgs = await App.geminiApi.generateCustomPropSvgs({
                            title: videoTitle,
                            beats: missedIdx.map((i) => flatBeats[i]),
                            storyboard: missedIdx.map((i) => aiStoryboard?.[i] || null),
                            signal
                        });
                        if (Array.isArray(patchSvgs)) {
                            await Promise.all(
                                missedIdx.map(async (targetIdx, pIdx) => {
                                    const item = patchSvgs[pIdx];
                                    if (!item) return;
                                    const url1 = typeof item === 'string' ? item : item.stage1Url;
                                    const url2 = typeof item === 'object' && item ? item.stage2Url : '';
                                    if (url1) {
                                        try { sceneCustomHeroImgs[targetIdx] = await App.mediaEngine.loadImageFromUrl(url1); } catch (_) {}
                                    }
                                    if (url2) {
                                        try { sceneCustomPhase2Imgs[targetIdx] = await App.mediaEngine.loadImageFromUrl(url2); } catch (_) {}
                                    }
                                })
                            );
                        }
                    } catch (_) {}
                }

                const aiOkCount = sceneLayeredData.filter(Boolean).length;
                if (aiOkCount === 0) {
                    App.toast.show('AI vẽ 3 lớp tạm quá tải → tự động dựng Hoạt Hình 2D Đạo Diễn + Minh họa AI 2 pha khớp giọng đọc.', 'warning');
                } else if (aiOkCount < flatBeats.length) {
                    App.toast.show(`AI đã sáng tác ${aiOkCount}/${flatBeats.length} cảnh 2D 3 lớp (${flatBeats.length - aiOkCount} cảnh dùng 2D 2 pha dự phòng).`, 'info');
                }
            } else if (visualStyle === 'ai-svg') {
                if (hasApiKey) {
                    updateStudioProgress(62, `AI đang vẽ ${flatBeats.length} tranh minh họa độc bản khớp từng câu nói...`);
                    const svgUrls = await App.geminiApi.generateCustomSceneSvgs({
                        title: videoTitle,
                        scenes: flatBeats.map((b) => b.text),
                        tone: storyTone,
                        signal,
                        onProgress: (done, total) => {
                            const pct = 62 + Math.round((done / Math.max(1, total)) * 30);
                            updateStudioProgress(pct, `AI đang vẽ minh họa độc bản cảnh ${done}/${total}...`);
                        }
                    });
                    await loadSvgBatchIntoIndices(
                        flatBeats.map((_, idx) => idx),
                        svgUrls
                    );
                    if (sceneImageObjs.every((img) => !img)) {
                        App.toast.show('AI SVG tạm quá tải → tự động dựng hoạt hình 2D khớp lời thoại.', 'warning');
                    }
                } else {
                    updateStudioProgress(72, `Chưa có API Key → dùng Hoạt hình 2D Offline cho ${flatBeats.length} cảnh...`);
                }
            } else if (visualStyle === 'ai-image' || visualStyle === 'ai-cartoon') {
                if (hasApiKey) {
                    const isCartoon = visualStyle === 'ai-cartoon';
                    let hitRateLimit = false;
                    for (let b = 0; b < flatBeats.length; b++) {
                        if (b > 0) await App.utils.sleep(800, signal);
                        const pct = 62 + Math.round((b / Math.max(1, flatBeats.length)) * 28);
                        updateStudioProgress(
                            pct,
                            isCartoon
                                ? `Nano Banana đang vẽ khung hình hoạt hình 2D cảnh ${b + 1}/${flatBeats.length}...`
                                : `Đang tạo ảnh AI cảnh ${b + 1}/${flatBeats.length} khớp lời thoại...`
                        );
                        const promptText =
                            visualPrompts[b] || visualPrompts[flatBeats[b].chapterIdx] || `${videoTitle}: ${flatBeats[b].text}`;
                        const imgRes = await App.geminiApi.fetchSceneImageDataUrl({ promptText, signal });
                        if (imgRes.dataUrl) {
                            try {
                                sceneImageObjs[b] = await App.mediaEngine.loadImageFromUrl(imgRes.dataUrl);
                            } catch (_) {
                                sceneImageObjs[b] = null;
                            }
                        }
                        if (imgRes.rateLimited) {
                            hitRateLimit = true;
                            break;
                        }
                    }

                    const missingIndices = [];
                    for (let b = 0; b < flatBeats.length; b++) {
                        if (!sceneImageObjs[b]) missingIndices.push(b);
                    }
                    if (missingIndices.length > 0) {
                        // Never revert photorealistic AI Photo requests back to cartoons! Fall back cleanly to Wikimedia real photography!
                        const usedUrls = new Set();
                        const usedPhotoIds = new Set();
                        const queries = typeof App.geminiApi.generateRealSceneSearchQueries === 'function'
                            ? await App.geminiApi.generateRealSceneSearchQueries({ title: videoTitle, beatTexts: flatBeats.map((b) => b.text), signal }).catch(() => [])
                            : [];
                        await Promise.all(
                            missingIndices.map(async (mIdx) => {
                                sceneStyleOverrides[mIdx] = 'photo';
                                sceneImageObjs[mIdx] = await App.mediaEngine.loadRealMediaForScene(
                                    mIdx,
                                    videoTitle,
                                    flatBeats[mIdx].text,
                                    queries[mIdx] || null,
                                    usedUrls,
                                    usedPhotoIds,
                                    { signal }
                                );
                            })
                        );
                        if (hitRateLimit) {
                            App.toast.show(
                                `Ảnh AI Nano Banana chạm hạn mức Free → tự động dùng ảnh chụp thực tế HD khớp ngữ cảnh cho ${missingIndices.length} cảnh!`,
                                'warning',
                                { duration: 5500 }
                            );
                        }
                    }
                } else {
                    const usedUrls = new Set();
                    const usedPhotoIds = new Set();
                    await Promise.all(
                        flatBeats.map(async (beat, idx) => {
                            sceneStyleOverrides[idx] = 'photo';
                            sceneImageObjs[idx] = await App.mediaEngine.loadRealMediaForScene(idx, videoTitle, beat.text, null, usedUrls, usedPhotoIds, { signal });
                        })
                    );
                    updateStudioProgress(72, `Chưa có API Key → dùng ảnh chụp thực tế cho ${flatBeats.length} cảnh...`);
                }
            } else if (visualStyle === 'google-flow') {
                const attachedClipsCount = texts.filter((_, cIdx) => Boolean(flowSceneSlots[cIdx]?.videoEl || flowSceneSlots[cIdx]?.imageObj)).length;
                updateStudioProgress(
                    64,
                    attachedClipsCount > 0
                        ? `Đang ghép ${attachedClipsCount}/${texts.length} clip Google Flow khớp từng câu nói...`
                        : `Đang chuẩn bị khung hình cho ${flatBeats.length} cảnh (chưa gắn clip Flow sẽ dùng ảnh AI/nền)...`
                );
                let completedCount = 0;
                const usedPhotoIds = new Set();
                const usedUrls = new Set();

                await Promise.all(
                    flatBeats.map(async (beat, beatIdx) => {
                        const slot = flowSceneSlots[beat.chapterIdx];
                        let imgObj = null;
                        let vidEl = null;

                        if (slot && (slot.videoEl || slot.imageObj)) {
                            if (slot.videoEl) {
                                vidEl = slot.videoEl;
                                imgObj = slot.posterImg || null;
                            } else {
                                imgObj = slot.imageObj;
                            }
                        } else {
                            const fallbackPrompt =
                                String(slot?.prompt || '').trim() ||
                                (Array.isArray(visualPrompts) ? visualPrompts[beat.chapterIdx] : '') ||
                                `${videoTitle}: ${beat.text}`;

                            if (hasApiKey && beat.beatInChapter === 0) {
                                const imgRes = await App.geminiApi
                                    .fetchSceneImageDataUrl({ promptText: fallbackPrompt, signal })
                                    .catch(() => ({ dataUrl: null }));
                                if (imgRes?.dataUrl) {
                                    try {
                                        imgObj = await App.mediaEngine.loadImageFromUrl(imgRes.dataUrl);
                                    } catch (_) {
                                        imgObj = null;
                                    }
                                }
                            }
                            if (!imgObj) {
                                sceneStyleOverrides[beatIdx] = 'photo';
                                imgObj = await App.mediaEngine.loadRealMediaForScene(
                                    beatIdx,
                                    videoTitle,
                                    beat.text,
                                    null,
                                    usedUrls,
                                    usedPhotoIds,
                                    { signal }
                                );
                            }
                        }

                        sceneVideoEls[beatIdx] = vidEl;
                        sceneImageObjs[beatIdx] = imgObj;
                        completedCount++;
                        const pct = 66 + Math.round((completedCount / flatBeats.length) * 30);
                        updateStudioProgress(pct, `Đã ghép ${completedCount}/${flatBeats.length} cảnh Google Flow khớp giọng đọc...`);
                    })
                );
            } else if (visualStyle === 'real-cinema' || visualStyle === 'photo') {
                updateStudioProgress(62, `AI đang tìm ${flatBeats.length} cảnh người thật & bối cảnh thực tế khớp từng câu...`);
                let completedCount = 0;
                const usedPhotoIds = new Set();
                const usedUrls = new Set();
                const realQueries = hasApiKey && typeof App.geminiApi.generateRealSceneSearchQueries === 'function'
                    ? await App.geminiApi.generateRealSceneSearchQueries({
                          title: videoTitle,
                          beatTexts: flatBeats.map((b) => b.text),
                          signal
                      }).catch(() => [])
                    : [];

                await Promise.all(
                    flatBeats.map(async (beat, beatIdx) => {
                        let imgObj = null;
                        let vidEl = null;
                        const uploaded = customImages[beatIdx] || (beat.beatInChapter === 0 ? customImages[beat.chapterIdx] : null);
                        if (uploaded) {
                            if (uploaded.kind === 'video' && uploaded.videoEl) {
                                vidEl = uploaded.videoEl;
                                imgObj = uploaded.posterImg || null;
                            } else {
                                imgObj = uploaded;
                            }
                        }

                        const qSpec = Array.isArray(realQueries) ? realQueries[beatIdx] : null;
                        if (qSpec?.focusTag && motionCues[beatIdx] && !motionCues[beatIdx].focusTag) {
                            motionCues[beatIdx].focusTag = qSpec.focusTag;
                        }

                        const allowAiImage =
                            !imgObj &&
                            !vidEl &&
                            needAiImagePrompts &&
                            beat.beatInChapter === 0 &&
                            (imageSourceMode === 'ai' || (imageSourceMode === 'hybrid' && (beat.chapterIdx === 0 || beat.chapterIdx === 2)));

                        if (allowAiImage) {
                            const imgRes = await App.geminiApi.fetchSceneImageDataUrl({
                                promptText: visualPrompts[beat.chapterIdx],
                                signal
                            });
                            if (imgRes.dataUrl) {
                                try {
                                    imgObj = await App.mediaEngine.loadImageFromUrl(imgRes.dataUrl);
                                } catch (_) {
                                    imgObj = null;
                                }
                            }
                        }

                        if (!imgObj && !vidEl) {
                            imgObj = await App.mediaEngine.loadRealMediaForScene(
                                beatIdx,
                                videoTitle,
                                beat.text,
                                qSpec,
                                usedUrls,
                                usedPhotoIds,
                                { signal }
                            );
                        }

                        sceneVideoEls[beatIdx] = vidEl;
                        sceneImageObjs[beatIdx] = imgObj;
                        completedCount++;
                        const pct = 64 + Math.round((completedCount / flatBeats.length) * 32);
                        updateStudioProgress(pct, `Đã ghép ${completedCount}/${flatBeats.length} cảnh thực tế khớp âm thanh...`);
                    })
                );
            } else {
                // Default AI 2D ('motion' / 'ui-motion'): Ask Gemini Free to draw TWO bespoke 2D vector art phases (Stage 1 -> Stage 2) per scene!
                if (hasApiKey && typeof App.geminiApi.generateCustomPropSvgs === 'function') {
                    updateStudioProgress(64, `AI đang sáng tác hoạt hình 2 pha (Stage 1 → 2) riêng cho ${flatBeats.length} cảnh...`);
                    try {
                        const customPropSvgs = await App.geminiApi.generateCustomPropSvgs({
                            title: videoTitle,
                            beats: flatBeats,
                            storyboard: aiStoryboard,
                            signal
                        });
                        if (Array.isArray(customPropSvgs)) {
                            await Promise.all(
                                customPropSvgs.map(async (item, idx) => {
                                    if (!item) return;
                                    const url1 = typeof item === 'string' ? item : item.stage1Url;
                                    const url2 = typeof item === 'object' && item ? item.stage2Url : '';
                                    if (url1) {
                                        try {
                                            sceneCustomHeroImgs[idx] = await App.mediaEngine.loadImageFromUrl(url1);
                                        } catch (_) {
                                            sceneCustomHeroImgs[idx] = null;
                                        }
                                    }
                                    if (url2) {
                                        try {
                                            sceneCustomPhase2Imgs[idx] = await App.mediaEngine.loadImageFromUrl(url2);
                                        } catch (_) {
                                            sceneCustomPhase2Imgs[idx] = null;
                                        }
                                    }
                                })
                            );
                        }
                    } catch (propErr) {
                        if (propErr.name === 'AbortError' || propErr.code === 'INVALID_API_KEY') throw propErr;
                        console.warn('Per-scene AI 2D hero illustration partial fallback:', propErr.message);
                    }
                }
                const customSvgLoadedCount = sceneCustomHeroImgs.filter(Boolean).length;
                updateStudioProgress(
                    88,
                    customSvgLoadedCount > 0
                        ? `AI đã sáng tác xong ${customSvgLoadedCount}/${flatBeats.length} cảnh 2D 2 pha độc bản khớp giọng đọc...`
                        : `Đang dựng ${flatBeats.length} phân cảnh hoạt hình 2D 2 pha khớp từng nhịp âm thanh...`
                );
            }

            const builtScenes = flatBeats.map((beat, beatIdx) => {
                const audioBuffer = flatAudioSlices[beatIdx];
                const rawAudioDur = audioBuffer && Number.isFinite(audioBuffer.duration) ? audioBuffer.duration : 2.5;
                const effectiveAudioDur = rawAudioDur / speedRate;
                const isMidSentenceCut = beat.beatInChapter < chapterBeatTexts[beat.chapterIdx].length - 1;
                const trailingGap = isMidSentenceCut ? 0.0 : (usedSingleStreamAudio ? 0.01 : 0.06);
                const clausePivot = findClausePivotRatio(beat.text);
                const speechPivot =
                    typeof App.mediaEngine.findAudioPivotRatio === 'function'
                        ? App.mediaEngine.findAudioPivotRatio(audioBuffer, clausePivot)
                        : clausePivot;
                const sceneArtTheme = artThemePool[(artThemePool.indexOf(videoArtTheme) + Math.floor(beatIdx / 2)) % artThemePool.length];

                return {
                    text: beat.text,
                    visualPrompt:
                        visualStyle === 'ai-image' || visualStyle === 'ai-cartoon'
                            ? (Array.isArray(visualPrompts) ? visualPrompts[beatIdx] : '') || beat.text
                            : (Array.isArray(visualPrompts) ? visualPrompts[beat.chapterIdx] : '') || beat.text,
                    visualStyle: sceneStyleOverrides[beatIdx],
                    artTheme: motionCues[beatIdx]?.artTheme || sceneArtTheme,
                    showSubtitles,
                    motionCue: motionCues[beatIdx],
                    imageObj: sceneImageObjs[beatIdx],
                    videoEl: sceneVideoEls[beatIdx],
                    customHeroImg: sceneCustomHeroImgs[beatIdx],
                    customPhase2Img: sceneCustomPhase2Imgs[beatIdx],
                    layeredAiScene: sceneLayeredData[beatIdx],
                    world3dConfig: motionCues[beatIdx]?.world3d || (App.stage3d?.resolveSceneWorld3d ? App.stage3d.resolveSceneWorld3d(motionCues[beatIdx], beatIdx) : null),
                    speechPivot,
                    audioBuffer,
                    playbackRate: speedRate,
                    duration: Math.max(0.7, effectiveAudioDur + trailingGap),
                    motionType: MOTION_TYPES[beatIdx % MOTION_TYPES.length]
                };
            });

            App.mediaEngine.setScenes(builtScenes, videoTitle);
            const socialRes = await socialCaptionPromise;
            setSocialCaptionPreview(socialRes);
            const totalSec = Math.round(App.mediaEngine.getTotalDuration());
            App.store.saveRecentProject?.({
                title: videoTitle,
                scenes: texts,
                visualStyle,
                voice: voiceName,
                bgm: bgmStyle,
                hashtags: currentTopicHashtags || socialRes?.hashtags || '',
                duration: totalSec
            });
            const beatCount = builtScenes.length;
            const missingBeatCount = beatHasRealTts.filter((v) => !v).length;

            if (missingBeatCount === beatCount) {
                const detailMsg = !hasApiKey
                    ? 'Trình duyệt này chưa nhập Gemini API Key → mới có nhạc nền, chưa có giọng đọc AI.'
                    : lastTtsError || 'Không nhận được giọng đọc AI (kiểm tra API Key hoặc quota 429).';
                updateStudioProgress(100, `Đã dựng ${beatCount} phân cảnh (${totalSec}s) — ${detailMsg}`, 'done');
                App.toast.show(detailMsg, 'warning', {
                    actionLabel: 'Cài Key',
                    onAction: () => App.modals.openSettingsModal(),
                    duration: 8000
                });
            } else if (missingBeatCount > 0) {
                const detailMsg = lastTtsError ? ` (${lastTtsError})` : '';
                updateStudioProgress(100, `Đã dựng ${beatCount} cảnh (${totalSec}s); có ${missingBeatCount}/${beatCount} cảnh thiếu giọng${detailMsg}.`, 'done');
                App.toast.show(`Đã tạo video ${beatCount} cảnh (${totalSec}s, ${beatCount - missingBeatCount}/${beatCount} cảnh có giọng AI)!`, 'warning');
            } else {
                updateStudioProgress(100, `Hoàn tất! Video ${beatCount} cảnh khớp từng nhịp âm thanh (${totalSec}s) đã sẵn sàng.`, 'done');
                App.toast.show(`Đã tạo xong video ${beatCount} phân cảnh (${totalSec}s) khớp 100% âm thanh!`);
            }

            syncStudioActionButtons({ exportReady: true, generateBusy: false });
            document.getElementById('vs-playback-controls')?.classList.remove('hidden');
            document.getElementById('vs-timer-badge')?.classList.remove('hidden');

            await App.mediaEngine.prebuildExportAssets?.(bgmStyle);
            await App.mediaEngine.prepareMixedPreviewWavUrl?.(bgmStyle);
            if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                setStudioMobileTab('preview');
            }
            await App.mediaEngine.startPlayback({ startAt: 0, bgmStyle, recordMode: false });
        } catch (err) {
            if (err.name === 'AbortError') {
                updateStudioProgress(0, 'Đã dừng xử lý AI.', 'error');
                return;
            }
            console.error(err);
            updateStudioProgress(0, err.message || 'Có lỗi xảy ra. Vui lòng thử lại!', 'error');
            App.toast.show(err.message || 'Lỗi tạo tài nguyên video', 'error');
        } finally {
            setCancelGenVisible(false);
            btn.innerHTML = prevBtnHtml;
            syncStudioActionButtons({ generateBusy: false });
            generationAbortController = null;
        }
    }

    async function handleRegenSocialCaption() {
        const btn = document.getElementById('btn-regen-social');
        if (!btn || btn.disabled) return;
        const scenes = getSceneInputs().map((el) => el.value.trim()).filter(Boolean);
        const title = document.getElementById('vs-title')?.value.trim() || scenes[0]?.slice(0, 60) || '';
        if (!title && scenes.length === 0) {
            App.toast.show('Hãy nhập tiêu đề hoặc lời thoại trước khi tạo Caption AI!', 'warning');
            return;
        }
        const tone = document.getElementById('vs-tone')?.value || 'viral';

        btn.disabled = true;
        const prevHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang viết...</span>';
        if (socialAbortController) socialAbortController.abort();
        socialAbortController = new AbortController();

        try {
            const res = await App.geminiApi.generateSocialCaption({
                title,
                scenes,
                tone,
                existingHashtags: currentTopicHashtags,
                forceRefresh: true,
                signal: socialAbortController.signal
            });
            setSocialCaptionPreview(res);
            App.toast.show('Đã tạo Caption + Hashtag mới sẵn sàng đăng!');
        } catch (err) {
            if (err.name !== 'AbortError') {
                App.toast.show(err.message || 'Không tạo được Caption AI lúc này.', 'warning');
            }
        } finally {
            btn.disabled = false;
            btn.innerHTML = prevHtml;
            socialAbortController = null;
        }
    }

    async function handleCopySocialCaption() {
        const area = document.getElementById('vs-social-caption');
        const text = area ? area.value.trim() : '';
        if (!text) {
            App.toast.show('Chưa có nội dung để copy.', 'warning');
            return;
        }
        const ok = await copyToClipboard(text);
        if (ok) {
            App.toast.show('Đã copy Nội dung + Hashtag! Dán ngay khi đăng Reels nhé.');
        } else {
            area.focus();
            area.select();
            App.toast.show('Hãy bấm Giữ -> Chọn Sao chép trong khung nội dung.', 'info');
        }
    }

    function handleTogglePlayPause() {
        App.mediaEngine.unlockAudioSync();
        const state = App.mediaEngine.getPlaybackState();
        const bgmStyle = document.getElementById('vs-bgm')?.value || 'upbeat';
        if (state.isPlaying) {
            App.mediaEngine.pausePlayback();
        } else {
            App.mediaEngine.startPlayback({ bgmStyle, recordMode: false });
        }
    }

    async function prepareDownloadAndShare(blob, mimeType, bgmStyle = 'upbeat', hasAudio = true, engineLabel = '') {
        revokeLastExport();

        const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
        const safeTitle = (document.getElementById('vs-title')?.value.trim() || 'facebook-reels')
            .toLowerCase()
            .replace(/[^a-z0-9\u00C0-\u1EF9]+/g, '-')
            .replace(/^-+|-+$/g, '');
        const baseName = safeTitle || 'facebook-reels';
        const filename = `${baseName}-reels.${ext}`;
        const url = URL.createObjectURL(blob);
        const sizeMB = (blob.size / (1024 * 1024)).toFixed(2);

        lastExportedFile = { blob, url, filename, ext, mimeType, sizeMB };

        const readyBox = document.getElementById('vs-export-ready-box');
        const infoEl = document.getElementById('vs-export-file-info');
        const manualLink = document.getElementById('btn-manual-download');
        const wavBtn = document.getElementById('btn-download-wav');
        const shareBtn = document.getElementById('btn-share-video');
        const previewVid = document.getElementById('vs-exported-preview');

        const tagInfo = engineLabel ? `${engineLabel} • ` : '';
        if (infoEl) {
            infoEl.textContent = hasAudio
                ? `File .${ext.toUpperCase()} (${tagInfo}${sizeMB} MB • Có âm thanh) sẵn sàng`
                : `File .${ext.toUpperCase()} (${tagInfo}${sizeMB} MB — nếu máy mất tiếng hãy tải thêm .WAV bên cạnh)`;
        }
        if (previewVid) {
            previewVid.src = url;
            previewVid.muted = false;
            previewVid.volume = 1.0;
            previewVid.classList.remove('hidden');
        }
        if (manualLink) {
            manualLink.href = url;
            manualLink.download = filename;
            manualLink.querySelector('span').textContent = `Tải .${ext.toUpperCase()}`;
        }

        if (wavBtn && App.mediaEngine.prepareMixedPreviewWavUrl) {
            try {
                const wavUrl = await App.mediaEngine.prepareMixedPreviewWavUrl(bgmStyle);
                if (wavUrl) {
                    wavBtn.href = wavUrl;
                    wavBtn.download = `${baseName}-audio.wav`;
                    wavBtn.classList.remove('hidden');
                }
            } catch (_) {}
        }

        if (shareBtn) {
            let canShareFiles = false;
            try {
                const testFile = new File([blob], filename, { type: mimeType });
                canShareFiles = Boolean(navigator.canShare && navigator.canShare({ files: [testFile] }));
            } catch (_) {
                canShareFiles = false;
            }
            shareBtn.classList.toggle('hidden', !canShareFiles);
        }

        syncStudioFeedbackSlot();
        readyBox?.classList.remove('hidden');

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);

        return ext;
    }

    async function handleShareExportedVideo() {
        if (!lastExportedFile) return;
        try {
            const file = new File([lastExportedFile.blob], lastExportedFile.filename, {
                type: lastExportedFile.mimeType
            });
            await navigator.share({
                files: [file],
                title: document.getElementById('vs-title')?.value.trim() || 'Reels Video'
            });
        } catch (err) {
            if (err && err.name !== 'AbortError') {
                App.toast.show('Hãy bấm nút "Tải" bên cạnh để lưu file về máy.', 'info');
            }
        }
    }

    function handleExportVideo() {
        const scenes = App.mediaEngine.getScenes();
        if (scenes.length === 0) return;

        const bgmStyle = document.getElementById('vs-bgm')?.value || 'upbeat';

        syncStudioActionButtons({ exportBusy: true });

        if (exportAbortController) exportAbortController.abort();
        exportAbortController = new AbortController();

        let exportGuard = { release: () => {} };
        const restoreButtons = () => {
            exportGuard.release();
            syncStudioActionButtons({ exportBusy: false });
            exportAbortController = null;
        };

        const runMediaRecorderFallback = () => {
            updateStudioProgress(0, 'Đang ghi hình chuẩn trình duyệt (chạy theo thời lượng video)...', 'loading');
            App.mediaEngine.startRecordingSync({
                bgmStyle,
                onRecordProgress: (pct) => {
                    updateStudioProgress(pct, `Đang ghi hình & đồng bộ âm thanh (${pct}%)...`, 'loading');
                },
                onRecordError: (err) => {
                    restoreButtons();
                    updateStudioProgress(0, err?.message || 'Lỗi khi xuất video.', 'error');
                    App.toast.show(err?.message || 'Không thể xuất video trên trình duyệt này.', 'error');
                },
                onRecordComplete: async (videoBlob, mimeType, hasAudioTrack = true) => {
                    const ext = await prepareDownloadAndShare(videoBlob, mimeType, bgmStyle, hasAudioTrack);
                    restoreButtons();
                    updateStudioProgress(
                        100,
                        hasAudioTrack
                            ? `Hoàn tất! Video .${ext.toUpperCase()} có âm thanh đã sẵn sàng tải về máy.`
                            : `Đã xuất .${ext.toUpperCase()} (nếu máy chặn audio trình duyệt, hãy tải thêm file .WAV bên cạnh).`,
                        'done'
                    );
                    App.toast.show(`Đã xuất video .${ext.toUpperCase()} thành công!`);
                }
            });
        };

        // Only use async fast WebCodecs path if pre-probe already confirmed H.264 + AAC support;
        // otherwise execute MediaRecorder 100% SYNCHRONOUSLY inside the user's tap gesture with ZERO awaits!
        if (App.mediaEngine.canFastExportSync?.()) {
            exportGuard = App.mediaEngine.prepareForExportSync
                ? App.mediaEngine.prepareForExportSync()
                : exportGuard;
            App.mediaEngine
                .fastExportVideo({
                    bgmStyle,
                    signal: exportAbortController.signal,
                    onProgress: (pct, msg) => updateStudioProgress(pct, msg, 'loading')
                })
                .then(async (fastResult) => {
                    if (fastResult && fastResult.blob) {
                        const ext = await prepareDownloadAndShare(
                            fastResult.blob,
                            fastResult.mimeType,
                            bgmStyle,
                            fastResult.hasAudio !== false,
                            fastResult.engineLabel || ''
                        );
                        restoreButtons();
                        updateStudioProgress(100, `Hoàn tất! Đã tạo file video .${ext.toUpperCase()} (${fastResult.engineLabel || 'H.264 + AAC'}) có âm thanh.`, 'done');
                        App.toast.show(`Đã xuất video .${ext.toUpperCase()} có âm thanh thành công!`);
                        return;
                    }
                    runMediaRecorderFallback();
                })
                .catch((fastErr) => {
                    if (fastErr?.name === 'AbortError') {
                        restoreButtons();
                        return;
                    }
                    console.warn('Fast WebCodecs export fallback to MediaRecorder:', fastErr);
                    runMediaRecorderFallback();
                });
            return;
        }

        runMediaRecorderFallback();
    }

    function init() {
        const canvas = document.getElementById('reels-canvas');
        const timerBadge = document.getElementById('vs-timer-badge');
        const scrubber = document.getElementById('vs-scrubber');
        const unmuteBtn = document.getElementById('btn-unmute-mobile-audio');

        let lastScrubberUpdate = 0;
        App.mediaEngine.bindCanvasElements(canvas, timerBadge, {
            onStateChange: syncPlaybackUI,
            onAudioBlocked: (blocked) => {
                unmuteBtn?.classList.toggle('hidden', !blocked);
            },
            onProgressUpdate: (elapsed, total) => {
                const now = performance.now();
                if (scrubber && !isSeeking && total > 0 && now - lastScrubberUpdate >= 100) {
                    lastScrubberUpdate = now;
                    scrubber.max = String(total);
                    scrubber.value = String(elapsed);
                }
            }
        });

        // Global one-time gesture unlock for mobile browsers (iOS Safari & Android Chrome)
        if (!App.videoStudio._unlockBound) {
            App.videoStudio._unlockBound = true;
            const unlockOnce = () => {
                App.mediaEngine.unlockAudioSync();
                document.removeEventListener('touchstart', unlockOnce);
                document.removeEventListener('pointerdown', unlockOnce);
            };
            document.addEventListener('touchstart', unlockOnce, { passive: true, once: true });
            document.addEventListener('pointerdown', unlockOnce, { passive: true, once: true });
        }

        unmuteBtn?.addEventListener('click', () => {
            App.mediaEngine.unlockAudioSync();
            unmuteBtn.classList.add('hidden');
            const bgmStyle = document.getElementById('vs-bgm')?.value || 'upbeat';
            const state = App.mediaEngine.getPlaybackState();
            App.mediaEngine.startPlayback({
                startAt: state.currentTime || 0,
                bgmStyle,
                recordMode: false
            });
        });

        canvas?.addEventListener('click', () => {
            if (App.mediaEngine.getScenes().length === 0) return;
            if (unmuteBtn && !unmuteBtn.classList.contains('hidden')) {
                unmuteBtn.click();
                return;
            }
            handleTogglePlayPause();
        });

        document.getElementById('vs-mobile-tabs')?.addEventListener('click', (e) => {
            const tabBtn = e.target.closest('button[data-vs-mob-tab]');
            if (tabBtn) setStudioMobileTab(tabBtn.dataset.vsMobTab);
        });
        document.getElementById('btn-studio-dump-keyword')?.addEventListener('click', () => handleStudioDumpKeyword(false));
        document.getElementById('vs-keyword-input')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleStudioDumpKeyword(false);
            }
        });
        document.getElementById('btn-toggle-import-content')?.addEventListener('click', () => {
            const panel = document.getElementById('vs-import-content-panel');
            if (!panel) return;
            const willOpen = panel.classList.contains('hidden');
            panel.classList.toggle('hidden');
            if (willOpen) document.getElementById('vs-raw-content-input')?.focus();
        });
        document.getElementById('btn-close-import-panel')?.addEventListener('click', () => {
            document.getElementById('vs-import-content-panel')?.classList.add('hidden');
        });
        document.getElementById('btn-dump-content-to-2d')?.addEventListener('click', () => handleImportContentTo2D(false));
        document.getElementById('btn-dump-and-generate-2d')?.addEventListener('click', () => handleImportContentTo2D(true));
        document.getElementById('btn-rewrite-story')?.addEventListener('click', handleEnhanceStorytelling);
        document.getElementById('btn-audit-content-safety')?.addEventListener('click', handleAuditContentSafety);
        document.getElementById('btn-apply-safe-fix')?.addEventListener('click', () => {
            if (!Array.isArray(pendingSafeFixScenes) || pendingSafeFixScenes.length === 0) return;
            renderSceneInputs(pendingSafeFixScenes);
            pendingSafeFixScenes = null;
            document.getElementById('btn-apply-safe-fix')?.classList.add('hidden');
            App.toast.show('Đã cập nhật lời thoại sang bản an toàn chính sách!');
        });
        document.getElementById('btn-add-scene')?.addEventListener('click', () => {
            const values = getSceneInputs().map((el) => el.value);
            if (values.length >= MAX_DIALOGUE_SCENES) return;
            values.push('');
            renderSceneInputs(values);
            const all = getSceneInputs();
            all[all.length - 1]?.focus();
        });
        document.getElementById('vs-scenes-container')?.addEventListener('input', () => {
            updateSceneCountUI();
            renderFlowBridgeList();
        });
        document.getElementById('vs-scenes-container')?.addEventListener('click', (e) => {
            const rmBtn = e.target.closest('button[data-remove-scene]');
            if (!rmBtn || rmBtn.disabled) return;
            const rmIdx = parseInt(rmBtn.dataset.removeScene, 10);
            const values = getSceneInputs().map((el) => el.value);
            if (values.length <= 2) return;
            values.splice(rmIdx, 1);
            if (flowSceneSlots[rmIdx]) {
                revokeFlowSlotMedia(flowSceneSlots[rmIdx]);
                flowSceneSlots.splice(rmIdx, 1);
            }
            renderSceneInputs(values);
        });
        document.getElementById('btn-generate-ai-assets')?.addEventListener('click', handleGenerateAssets);
        document.getElementById('btn-preview-generate-ai')?.addEventListener('click', handleGenerateAssets);
        document.getElementById('btn-cancel-ai-gen')?.addEventListener('click', () => {
            if (generationAbortController) {
                generationAbortController.abort();
                generationAbortController = null;
            }
            setCancelGenVisible(false);
            updateStudioProgress(0, 'Đã hủy tiến trình AI theo yêu cầu.', 'error');
            App.toast.show('Đã dừng tiến trình AI.', 'info');
        });
        document.getElementById('btn-export-video')?.addEventListener('click', handleExportVideo);
        document.getElementById('btn-preview-export-video')?.addEventListener('click', handleExportVideo);
        activeMobileTab = 'edit';
        syncStudioActionButtons();
        syncStudioFeedbackSlot();
        if (!resizeSlotBound && typeof global.addEventListener === 'function') {
            resizeSlotBound = true;
            global.addEventListener('resize', syncStudioFeedbackSlot);
        }
        document.getElementById('btn-share-video')?.addEventListener('click', handleShareExportedVideo);
        document.getElementById('btn-regen-social')?.addEventListener('click', handleRegenSocialCaption);
        document.getElementById('btn-copy-social')?.addEventListener('click', handleCopySocialCaption);
        document.getElementById('btn-preview-bgm')?.addEventListener('click', () => {
            App.mediaEngine.unlockAudioSync();
            const bgmStyle = document.getElementById('vs-bgm')?.value || 'upbeat';
            if (bgmStyle === 'none') {
                App.toast.show('Bạn đang chọn "Chỉ Giọng Đọc" (không có nhạc nền).', 'info');
                return;
            }
            App.mediaEngine.previewBgmSample(bgmStyle, 4.0);
        });
        document.getElementById('btn-preview-play')?.addEventListener('click', handleTogglePlayPause);
        document.getElementById('btn-preview-replay')?.addEventListener('click', () => {
            App.mediaEngine.unlockAudioSync();
            const bgmStyle = document.getElementById('vs-bgm')?.value || 'upbeat';
            App.mediaEngine.startPlayback({ startAt: 0, bgmStyle, recordMode: false });
        });
        document.getElementById('vs-upload-images')?.addEventListener('change', handleCustomImagesUpload);
        document.getElementById('btn-clear-custom-images')?.addEventListener('click', () => {
            customImages = [];
            const uploadInput = document.getElementById('vs-upload-images');
            if (uploadInput) uploadInput.value = '';
            updateImageStatusLabel();
            App.toast.show('Đã xóa ảnh tải lên, dùng ảnh tự động.', 'info');
        });

        if (scrubber) {
            scrubber.addEventListener('input', (e) => {
                isSeeking = true;
                App.mediaEngine.renderFrameAtTime(parseFloat(e.target.value) || 0);
            });
            const commitSeek = (e) => {
                if (!isSeeking) return;
                isSeeking = false;
                App.mediaEngine.seekTo(parseFloat(e.target.value) || 0);
            };
            scrubber.addEventListener('change', commitSeek);
            scrubber.addEventListener('pointerup', () => {
                setTimeout(() => {
                    isSeeking = false;
                }, 0);
            });
            scrubber.addEventListener('touchend', () => {
                setTimeout(() => {
                    isSeeking = false;
                }, 0);
            });
        }

        const visualStyleEl = document.getElementById('vs-visual-style');
        const photoRowEl = document.getElementById('vs-photo-options-row');
        const vrmRowEl = document.getElementById('vs-vrm-options-row');
        const flowPanelEl = document.getElementById('vs-flow-bridge-panel');
        const syncStyleControls = () => {
            if (!visualStyleEl) return;
            const val = visualStyleEl.value;
            photoRowEl?.classList.toggle('hidden', val !== 'photo' && val !== 'real-cinema');
            vrmRowEl?.classList.toggle('hidden', val !== '3d-cinema');
            flowPanelEl?.classList.toggle('hidden', val !== 'google-flow');
            if (val === 'google-flow') {
                renderFlowBridgeList();
            }
        };
        visualStyleEl?.addEventListener('change', syncStyleControls);
        syncStyleControls();

        document.getElementById('btn-flow-gen-prompts')?.addEventListener('click', handleGenerateFlowPrompts);
        document.getElementById('btn-flow-copy-all')?.addEventListener('click', handleCopyAllFlowPrompts);
        document.getElementById('vs-flow-batch-upload')?.addEventListener('change', handleFlowBatchUpload);
        document.getElementById('btn-flow-clear-all')?.addEventListener('click', () => {
            clearAllFlowClips({ resetPrompts: false });
            App.toast.show('Đã xóa tất cả clip Google Flow đã gắn.', 'info');
        });

        const flowListEl = document.getElementById('vs-flow-scenes-list');
        flowListEl?.addEventListener('input', (e) => {
            const ta = e.target.closest('textarea[data-flow-prompt-idx]');
            if (!ta) return;
            const idx = parseInt(ta.dataset.flowPromptIdx, 10);
            if (!Number.isNaN(idx) && flowSceneSlots[idx]) {
                flowSceneSlots[idx].prompt = ta.value;
                updateFlowSummaryOnly();
            }
        });
        flowListEl?.addEventListener('change', (e) => {
            const fileInp = e.target.closest('input[data-flow-file-input]');
            if (!fileInp) return;
            const idx = parseInt(fileInp.dataset.flowFileInput, 10);
            const file = fileInp.files?.[0];
            if (!Number.isNaN(idx) && file) {
                attachFileToFlowSlot(idx, file);
            }
        });
        flowListEl?.addEventListener('click', async (e) => {
            const copyBtn = e.target.closest('button[data-flow-copy-idx]');
            if (copyBtn) {
                const idx = parseInt(copyBtn.dataset.flowCopyIdx, 10);
                const p = String(flowSceneSlots[idx]?.prompt || '').trim();
                if (!p) {
                    App.toast.show(`Cảnh ${idx + 1} chưa có Prompt. Bấm "Sinh Prompt Veo" hoặc nhập prompt trước!`, 'info');
                    return;
                }
                const ok = await copyToClipboard(p);
                if (ok) {
                    const prev = copyBtn.innerHTML;
                    copyBtn.innerHTML = '<i class="fa-solid fa-check"></i><span>Đã copy</span>';
                    setTimeout(() => {
                        copyBtn.innerHTML = prev;
                    }, 1400);
                } else {
                    App.toast.show('Không thể tự động copy, hãy copy trực tiếp trong ô.', 'warning');
                }
                return;
            }
            const rmBtn = e.target.closest('button[data-flow-remove-media]');
            if (rmBtn) {
                const idx = parseInt(rmBtn.dataset.flowRemoveMedia, 10);
                if (!Number.isNaN(idx) && flowSceneSlots[idx]) {
                    revokeFlowSlotMedia(flowSceneSlots[idx]);
                    renderFlowBridgeList();
                }
            }
        });
        flowListEl?.addEventListener('dragover', (e) => {
            const card = e.target.closest('[data-flow-card]');
            if (!card) return;
            e.preventDefault();
            card.classList.add('border-[#105aff]', 'ring-2', 'ring-[#105aff]/20');
        });
        flowListEl?.addEventListener('dragleave', (e) => {
            const card = e.target.closest('[data-flow-card]');
            if (!card) return;
            card.classList.remove('border-[#105aff]', 'ring-2', 'ring-[#105aff]/20');
        });
        flowListEl?.addEventListener('drop', (e) => {
            const card = e.target.closest('[data-flow-card]');
            if (!card) return;
            e.preventDefault();
            card.classList.remove('border-[#105aff]', 'ring-2', 'ring-[#105aff]/20');
            const idx = parseInt(card.dataset.flowCard, 10);
            const file = e.dataTransfer?.files?.[0];
            if (!Number.isNaN(idx) && file) {
                attachFileToFlowSlot(idx, file);
            }
        });

        const vrmInput = document.getElementById('vs-upload-vrm');
        const vrmStatus = document.getElementById('vs-vrm-status');
        const vrmClearBtn = document.getElementById('btn-clear-vrm');
        vrmInput?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file || !App.stage3d) return;
            if (vrmStatus) vrmStatus.textContent = `Đang nạp nhân vật 3D "${file.name}"...`;
            try {
                const res = await App.stage3d.loadVrmFromFile(file);
                if (res.ok) {
                    if (vrmStatus) vrmStatus.textContent = `Đang dùng VRM 3D: ${res.name} (khớp khẩu hình & biểu cảm)`;
                    vrmClearBtn?.classList.remove('hidden');
                    App.toast.show(`Đã nạp nhân vật 3D VRM "${res.name}"!`);
                    const st = App.mediaEngine.getPlaybackState();
                    if (App.mediaEngine.getScenes().length > 0) App.mediaEngine.renderFrameAtTime(st.currentTime || 0);
                }
            } catch (err) {
                if (vrmStatus) vrmStatus.textContent = 'Không thể nạp file .vrm này, dùng MC 3D mặc định.';
                App.toast.show(err?.message || 'Lỗi đọc file .vrm', 'error');
            }
        });
        vrmClearBtn?.addEventListener('click', () => {
            App.stage3d?.clearVrmAvatar();
            if (vrmInput) vrmInput.value = '';
            if (vrmStatus) vrmStatus.textContent = 'Mặc định: MC 3D Stylized dựng sẵn (hỗ trợ tải file .vrm bất kỳ để thay nhân vật)';
            vrmClearBtn.classList.add('hidden');
            const st = App.mediaEngine.getPlaybackState();
            if (App.mediaEngine.getScenes().length > 0) App.mediaEngine.renderFrameAtTime(st.currentTime || 0);
        });

        document.getElementById('vs-subtitles')?.addEventListener('change', (e) => {
            const enabled = e.target.value === 'on';
            const list = App.mediaEngine.getScenes();
            if (!list || list.length === 0) return;
            list.forEach((sc) => {
                sc.showSubtitles = enabled;
            });
            const st = App.mediaEngine.getPlaybackState();
            App.mediaEngine.renderFrameAtTime(st.currentTime || 0);
        });
    }

    App.videoStudio = {
        init,
        open,
        openFromScratch,
        openFromTemplate,
        openFromUserScript,
        ensureWorkspaceReady,
        abortActiveTasks: cancelOngoingRequests,
        close
    };
})(window);

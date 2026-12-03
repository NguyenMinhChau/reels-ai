/* ==========================================================================
   Library View — Template Grid, Search, Category Filter & AI Idea Dump
   - Uses DocumentFragment & event delegation (no inline onclick)
   - Skips redundant re-renders via signature check & dirty flag
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { CATEGORY_BADGES } = App.CONFIG;
    const { escapeHtml, debounce, copyToClipboard } = App.utils;

    let isDirty = true;
    let lastSignature = '';
    let currentPage = 1;
    let pageSize = 9;
    let lastFilterKey = '';
    let dumpAbortController = null;
    let isAutoDumpRunning = false;
    let trendsAbortController = null;
    let cachedTrendItems = [];
    const AUTO_DUMP_SESSION_KEY = 'reels_auto_dumped_v1';

    function hasAutoDumped() {
        try {
            return window.sessionStorage.getItem(AUTO_DUMP_SESSION_KEY) === '1';
        } catch (e) {
            return false;
        }
    }

    function markAutoDumped() {
        try {
            window.sessionStorage.setItem(AUTO_DUMP_SESSION_KEY, '1');
        } catch (e) {}
    }

    function getFilteredTemplates(state) {
        return state.templates.filter((item) => {
            if (state.currentCategory !== 'all' && item.category !== state.currentCategory) return false;
            if (state.onlyNewTemplates && !item.isNew) return false;
            if (state.searchQuery) {
                const hay = `${item.title} ${item.hook} ${item.body} ${item.hashtags || ''}`.toLowerCase();
                if (!hay.includes(state.searchQuery)) return false;
            }
            return true;
        });
    }

    function updateCategoryControls(state) {
        const allBtn = document.querySelector('.cat-btn[data-cat="all"]');
        if (allBtn) allBtn.textContent = `Tất cả (${state.templates.length})`;

        document.querySelectorAll('.cat-btn').forEach((btn) => {
            const active = btn.dataset.cat === state.currentCategory;
            btn.className = active
                ? 'cat-btn active shrink-0 h-8 px-3 rounded-xl text-xs font-bold bg-[#0c1b21] dark:bg-[#105aff] text-white border border-transparent transition cursor-pointer inline-flex items-center justify-center whitespace-nowrap'
                : 'cat-btn shrink-0 h-8 px-3 rounded-xl text-xs font-bold bg-[#f7f9fc] dark:bg-[#1d2630] text-[#5a666c] dark:text-white/70 border border-[#e6e9ed] dark:border-white/10 hover:border-[#105aff] hover:text-[#105aff] dark:hover:text-[#709bff] transition cursor-pointer inline-flex items-center justify-center whitespace-nowrap';
        });

        const newToggle = document.getElementById('btn-filter-new');
        if (newToggle) {
            newToggle.className = state.onlyNewTemplates
                ? 'shrink-0 h-8 px-3 rounded-xl text-xs font-bold bg-[#ff5900] text-white border border-[#ff5900] transition cursor-pointer inline-flex items-center justify-center gap-1 whitespace-nowrap'
                : 'shrink-0 h-8 px-3 rounded-xl text-xs font-bold bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900] dark:text-[#ff7a33] border border-[#ffe2cc] dark:border-[#ff5900]/30 hover:bg-[#ffe2cc] transition cursor-pointer inline-flex items-center justify-center gap-1 whitespace-nowrap';
        }
    }

    function getPaginationPages(totalPages, activePage) {
        if (totalPages <= 5) {
            return Array.from({ length: totalPages }, (_, i) => i + 1);
        }
        const pages = [1];
        if (activePage > 3) pages.push('...');
        const start = Math.max(2, activePage - 1);
        const end = Math.min(totalPages - 1, activePage + 1);
        for (let p = start; p <= end; p++) pages.push(p);
        if (activePage < totalPages - 2) pages.push('...');
        pages.push(totalPages);
        return pages;
    }

    function renderPagination(totalItems, totalPages, startIdx, endIdx) {
        const bar = document.getElementById('library-pagination');
        const summary = document.getElementById('library-page-summary');
        const controls = document.getElementById('library-page-controls');
        if (!bar || !summary || !controls) return;

        if (totalItems === 0) {
            bar.classList.add('hidden');
            return;
        }
        bar.classList.remove('hidden');
        summary.textContent = `Hiển thị ${startIdx + 1}–${endIdx} / ${totalItems} kịch bản`;

        const prevDisabled = currentPage <= 1 ? 'disabled' : '';
        const nextDisabled = currentPage >= totalPages ? 'disabled' : '';
        const pageButtons = getPaginationPages(totalPages, currentPage)
            .map((p) => {
                if (p === '...') {
                    return '<span class="px-1.5 text-xs text-[#8a949a] select-none">…</span>';
                }
                const activeCls =
                    p === currentPage
                        ? 'bg-[#105aff] text-white border-[#105aff] shadow-sm'
                        : 'bg-[#f7f9fc] dark:bg-[#1d2630] text-[#0c1b21] dark:text-white/80 border-[#e6e9ed] dark:border-white/10 hover:border-[#105aff] dark:hover:bg-[#25303c]';
                return `<button type="button" data-lib-page="${p}" class="min-w-[30px] h-8 px-2 rounded-lg border text-xs font-mono font-bold transition cursor-pointer ${activeCls}">${p}</button>`;
            })
            .join('');

        controls.innerHTML = `
            <button type="button" data-lib-page="${currentPage - 1}" ${prevDisabled} class="h-8 px-2.5 rounded-lg border border-[#e6e9ed] dark:border-white/10 bg-[#f7f9fc] dark:bg-[#1d2630] hover:bg-[#eef1f6] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold text-[#0c1b21] dark:text-white/80 transition cursor-pointer flex items-center gap-1">
                <i class="fa-solid fa-chevron-left text-[10px]"></i><span class="hidden sm:inline">Trước</span>
            </button>
            ${pageButtons}
            <button type="button" data-lib-page="${currentPage + 1}" ${nextDisabled} class="h-8 px-2.5 rounded-lg border border-[#e6e9ed] dark:border-white/10 bg-[#f7f9fc] dark:bg-[#1d2630] hover:bg-[#eef1f6] disabled:opacity-40 disabled:cursor-not-allowed text-xs font-bold text-[#0c1b21] dark:text-white/80 transition cursor-pointer flex items-center gap-1">
                <span class="hidden sm:inline">Sau</span><i class="fa-solid fa-chevron-right text-[10px]"></i>
            </button>
        `;
    }

    function buildTemplateCardElement(item) {
        const badge = CATEGORY_BADGES[item.category] || CATEGORY_BADGES.lifehack;
        const card = document.createElement('article');
        card.className =
            'min-w-0 h-full xood-surface rounded-2xl p-4 sm:p-5 flex flex-col justify-between card-hover';
        card.dataset.templateId = item.id;

        const newBadgeHtml = item.isNew
            ? '<span class="px-2 py-0.5 text-[10px] font-mono font-extrabold bg-[#ff5900] text-white rounded-full">MỚI</span>'
            : '';

        const deleteBtnHtml = item.isNew
            ? `<button type="button" data-action="delete-tpl" data-id="${escapeHtml(item.id)}" class="w-7 h-7 rounded-lg hover:bg-[#fee2e2] dark:hover:bg-rose-500/15 text-[#8a949a] hover:text-[#dc2626] flex items-center justify-center transition cursor-pointer" title="Xóa ý tưởng này"><i class="fa-solid fa-trash text-xs"></i></button>`
            : '';

        card.innerHTML = `
            <div class="flex-1 flex flex-col min-w-0">
                <div class="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                    <div class="flex items-center gap-1.5 min-w-0">
                        <span class="px-2.5 py-1 rounded-lg text-[11px] font-bold border ${badge.cls} truncate">${badge.label}</span>
                        ${newBadgeHtml}
                    </div>
                    <div class="flex items-center gap-1.5 text-[11px] font-mono font-bold text-[#5a666c] dark:text-white/60 shrink-0">
                        <span><i class="fa-regular fa-clock mr-1"></i>${escapeHtml(item.duration)}</span>
                        <span class="text-[#16a34a] dark:text-emerald-300 bg-[#dcfce7]/70 dark:bg-emerald-500/15 px-2 py-0.5 rounded-md"><i class="fa-solid fa-fire mr-0.5"></i>${escapeHtml(item.viralScore)}</span>
                        ${deleteBtnHtml}
                    </div>
                </div>

                <h3 class="font-extrabold text-[#0c1b21] dark:text-white text-base mb-2.5 leading-snug line-clamp-2 min-h-[2.75rem]">${escapeHtml(item.title)}</h3>

                <div class="bg-[#fff0e8]/75 dark:bg-[#2a1c12]/65 border border-[#ffe2cc] dark:border-[#ff5900]/25 rounded-xl p-2.5 mb-2.5">
                    <span class="text-[10px] font-extrabold uppercase tracking-wider text-[#ff5900] dark:text-[#ff7a33] block mb-0.5">⚡ Hook 3s đầu:</span>
                    <p class="text-xs font-semibold text-[#1f2c33] dark:text-white/85 leading-relaxed line-clamp-2">"${escapeHtml(item.hook)}"</p>
                </div>

                <div class="flex-1 text-xs text-[#5a666c] dark:text-white/70 whitespace-pre-line leading-relaxed mb-2.5 bg-[#f7f9fc] dark:bg-[#1d2630] p-3 rounded-xl border border-[#e6e9ed] dark:border-white/10 line-clamp-5 min-h-[5.5rem]">${escapeHtml(item.body)}</div>
                ${item.hashtags ? `<p class="text-[11px] font-mono font-semibold text-[#105aff] dark:text-[#709bff] mb-3 truncate">${escapeHtml(item.hashtags)}</p>` : ''}
            </div>

            <div class="pt-3 border-t border-[#e6e9ed] dark:border-white/10 flex items-center gap-2">
                <button type="button" data-action="studio" data-id="${escapeHtml(item.id)}" class="flex-1 h-9 px-3 rounded-xl xood-btn-primary active:scale-[0.98] text-xs font-extrabold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer">
                    <i class="fa-solid fa-wand-magic-sparkles"></i> <span>Tạo Video AI</span>
                </button>
                <button type="button" data-action="copy-tpl" data-id="${escapeHtml(item.id)}" class="w-9 h-9 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] dark:hover:bg-[#25303c] active:scale-[0.98] text-[#1f2c33] dark:text-white/80 text-xs font-bold transition inline-flex items-center justify-center shrink-0 cursor-pointer" title="Copy nội dung &amp; Hashtag đăng MXH">
                    <i class="fa-regular fa-copy text-[#16a34a] dark:text-emerald-400"></i>
                </button>
                <button type="button" data-action="schedule" data-id="${escapeHtml(item.id)}" class="h-9 px-3 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef4ff] hover:border-[#c0d4ff] active:scale-[0.98] text-[#0c1b21] dark:text-white/85 text-xs font-bold transition inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer" title="Đưa vào bảng lịch đăng">
                    <i class="fa-solid fa-calendar-plus text-[#105aff] dark:text-[#709bff]"></i> <span>Lên lịch</span>
                </button>
            </div>
        `;
        return card;
    }

    function renderHomeRecentGrid(state) {
        const recentGrid = document.getElementById('home-recent-grid');
        if (!recentGrid) return;
        const recentItems = (state.templates || []).slice(0, 6);
        if (recentItems.length === 0) {
            recentGrid.innerHTML = `
                <div class="col-span-full xood-surface rounded-2xl border-dashed border-[#ffe2cc] dark:border-[#ff5900]/40 p-8 text-center space-y-2.5">
                    <div class="w-11 h-11 rounded-2xl bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900] mx-auto flex items-center justify-center text-lg">
                        <i class="fa-solid fa-wand-magic-sparkles"></i>
                    </div>
                    <p class="text-sm font-extrabold text-[#0c1b21] dark:text-white">Chưa có kịch bản nào — Nhập từ khóa phía trên để AI tạo ngay</p>
                    <p class="text-xs text-[#5a666c] dark:text-white/60 max-w-md mx-auto">Mỗi lần AI Dump sẽ tạo 5 kịch bản độc bản theo đúng chủ đề bạn muốn và lưu tự động vào Kho.</p>
                </div>
            `;
            return;
        }
        const frag = document.createDocumentFragment();
        recentItems.forEach((item) => frag.appendChild(buildTemplateCardElement(item)));
        recentGrid.innerHTML = '';
        recentGrid.appendChild(frag);
    }

    function render(force = false) {
        const state = App.store.getState();
        updateCategoryControls(state);
        renderHomeRecentGrid(state);

        const grid = document.getElementById('template-grid');
        if (!grid) return;

        const filterKey = `${state.currentCategory}|${state.searchQuery}|${state.onlyNewTemplates}`;
        if (filterKey !== lastFilterKey) {
            currentPage = 1;
            lastFilterKey = filterKey;
        }

        const filtered = getFilteredTemplates(state);
        const totalItems = filtered.length;
        const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
        if (currentPage > totalPages) currentPage = totalPages;
        if (currentPage < 1) currentPage = 1;

        const startIdx = (currentPage - 1) * pageSize;
        const pageItems = filtered.slice(startIdx, startIdx + pageSize);
        const endIdx = startIdx + pageItems.length;

        const signature = `${filterKey}|p=${currentPage}|ps=${pageSize}|${pageItems.map((i) => i.id).join(',')}`;

        if (!force && !isDirty && signature === lastSignature) {
            return;
        }
        isDirty = false;
        lastSignature = signature;

        renderPagination(totalItems, totalPages, startIdx, endIdx);

        if (filtered.length === 0) {
            const isEmptyStore = state.templates.length === 0;
            grid.innerHTML = isEmptyStore
                ? `
                <div class="col-span-full xood-surface rounded-2xl border-dashed border-[#ffe2cc] dark:border-[#ff5900]/40 p-10 text-center space-y-3">
                    <div class="w-12 h-12 rounded-2xl bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900] mx-auto flex items-center justify-center text-xl">
                        <i class="fa-solid fa-wand-magic-sparkles"></i>
                    </div>
                    <p class="text-sm font-extrabold text-[#0c1b21] dark:text-white">Kho đang trống — 100% hiển thị kịch bản do AI tạo</p>
                    <p class="text-xs text-[#5a666c] dark:text-white/60 max-w-md mx-auto">Vào <a href="index.html" class="underline font-bold text-[#105aff]">Trang chủ (AI Pilot)</a> hoặc nhập từ khóa để Gemini AI tạo kịch bản mới cho bạn.</p>
                </div>
            `
                : `
                <div class="col-span-full xood-surface rounded-2xl border-dashed border-[#d0d5db] dark:border-white/15 p-10 text-center space-y-3">
                    <div class="w-12 h-12 rounded-2xl bg-[#f7f9fc] dark:bg-[#1d2630] text-[#8a949a] mx-auto flex items-center justify-center text-xl">
                        <i class="fa-solid fa-magnifying-glass"></i>
                    </div>
                    <p class="text-sm font-bold text-[#0c1b21] dark:text-white">Không tìm thấy kịch bản phù hợp</p>
                    <p class="text-xs text-[#5a666c] dark:text-white/60">Thử từ khóa khác hoặc sang Trang chủ AI Pilot để tạo kịch bản mới đúng chủ đề bạn muốn.</p>
                </div>
            `;
            return;
        }

        const fragment = document.createDocumentFragment();
        pageItems.forEach((item) => fragment.appendChild(buildTemplateCardElement(item)));

        grid.innerHTML = '';
        grid.appendChild(fragment);
    }

    async function handleDumpFreshScripts({ isAuto = false } = {}) {
        const btn = document.getElementById('btn-dump-scripts');
        const btnKw = document.getElementById('btn-dump-keyword');
        const autoBanner = document.getElementById('library-auto-dump-status');
        const triggerBtn = btn || btnKw;
        if (!triggerBtn) return;
        if (triggerBtn.disabled) {
            if (!isAuto && isAutoDumpRunning && dumpAbortController) {
                dumpAbortController.abort();
            } else {
                return;
            }
        }

        const state = App.store.getState();

        isAutoDumpRunning = isAuto;
        if (btn) btn.disabled = true;
        if (btnKw) btnKw.disabled = true;
        const originalHTML = btn ? btn.innerHTML : '';
        const originalKwHtml = btnKw ? btnKw.innerHTML : '';
        if (btn) {
            btn.innerHTML = isAuto
                ? '<i class="fa-solid fa-spinner fa-spin"></i> <span>AI đang tự động Dump...</span>'
                : '<i class="fa-solid fa-spinner fa-spin"></i> <span>AI đang sáng tạo...</span>';
        }
        if (btnKw) {
            btnKw.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang Dump...</span>';
        }

        if (isAuto && autoBanner) {
            autoBanner.classList.remove('hidden');
            autoBanner.textContent = '✨ AI đang tự động sáng tạo kịch bản mới cho bạn (tối đa ~20s)...';
        }

        if (dumpAbortController) dumpAbortController.abort();
        const localController = new AbortController();
        dumpAbortController = localController;

        try {
            const tone = document.getElementById('library-tone')?.value || 'viral';
            const durationTarget = document.getElementById('library-duration')?.value || '30s';
            const customTopic = document.getElementById('library-custom-topic')?.value.trim() || '';
            const generatedList = await App.geminiApi.dumpFreshScripts({
                existingTitles: state.templates.map((s) => s.title),
                category: state.currentCategory,
                categoryLabel: CATEGORY_BADGES[state.currentCategory]?.label,
                customTopic,
                tone,
                durationTarget,
                count: 5,
                signal: localController.signal
            });

            if (autoBanner) autoBanner.classList.add('hidden');
            const addedCount = App.store.prependTemplates(generatedList);
            if (addedCount > 0) {
                App.toast.show(
                    isAuto
                        ? `AI đã tự động Dump thêm ${addedCount} kịch bản mới cho bạn!`
                        : `Đã thêm ${addedCount} kịch bản đời sống mới (không trùng lặp)!`
                );
            } else if (!isAuto) {
                App.toast.show('Không có kịch bản mới nào được thêm, hãy thử lại nhé!', 'info');
            }
        } catch (err) {
            if (err.name === 'AbortError') return;
            if (isAuto) {
                if (autoBanner) {
                    autoBanner.classList.remove('hidden');
                    if (err.code === 'INVALID_API_KEY') {
                        autoBanner.innerHTML =
                            '🔑 Chưa cài Gemini API Key — bấm <button type="button" id="btn-banner-open-key" class="underline font-extrabold text-[#105aff] dark:text-[#709bff] cursor-pointer">Nhập Gemini API Key</button> để AI tự tạo kịch bản &amp; video hoàn toàn thật (không dùng dữ liệu mẫu).';
                        document.getElementById('btn-banner-open-key')?.addEventListener('click', () => App.modals.openSettingsModal());
                    } else {
                        autoBanner.textContent = `⚠️ Auto Dump: ${err.message || 'Không phản hồi kịp'}. Bạn có thể bấm lại "Dump Thêm 5 Ý Tưởng Mới" hoặc kiểm tra API Key.`;
                    }
                }
                console.warn('Auto-dump skipped:', err.message);
                return;
            }

            if (err.code === 'INVALID_API_KEY') {
                App.toast.show(err.message, 'error', {
                    actionLabel: 'Cài Key',
                    onAction: () => App.modals.openSettingsModal()
                });
            } else {
                App.toast.show(err.message || 'Lỗi khi Dump ý tưởng AI', 'error');
            }
        } finally {
            isAutoDumpRunning = false;
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalHTML;
            }
            if (btnKw) {
                btnKw.disabled = false;
                btnKw.innerHTML = originalKwHtml;
            }
            if (dumpAbortController === localController) {
                dumpAbortController = null;
            }
        }
    }

    function maybeAutoDumpOnBoot() {
        const state = App.store.getState();
        if (hasAutoDumped() || !state.autoDumpOnBoot) return;
        if (!document.getElementById('btn-dump-scripts') && !document.getElementById('btn-dump-keyword')) return;
        if (!state.apiKey || !state.apiKey.trim()) {
            const autoBanner = document.getElementById('library-auto-dump-status');
            if (autoBanner) {
                autoBanner.classList.remove('hidden');
                autoBanner.innerHTML =
                    '🔑 Chưa cài Gemini API Key — bấm <button type="button" id="btn-banner-open-key" class="underline font-extrabold text-[#105aff] dark:text-[#709bff] cursor-pointer">Nhập Gemini API Key</button> để AI tự tạo kịch bản &amp; video hoàn toàn thật.';
                document.getElementById('btn-banner-open-key')?.addEventListener('click', () => App.modals.openSettingsModal());
            }
            return;
        }
        markAutoDumped();
        handleDumpFreshScripts({ isAuto: true });
    }

    function renderDailyTrends(result) {
        const grid = document.getElementById('daily-trends-grid');
        const dateBadge = document.getElementById('daily-trends-date-badge');
        if (!grid) return;

        const items = Array.isArray(result?.items) ? result.items : [];
        cachedTrendItems = items;

        if (dateBadge) {
            if (result?.sourceType === 'gemini-search') {
                dateBadge.textContent = `${result.dateDisplay} • Google Search (Gemini Free)`;
            } else if (result?.sourceType === 'rss-gemini-free') {
                dateBadge.textContent = `${result.dateDisplay} • Google News / VnExpress + Gemini Free`;
            } else if (result?.sourceType === 'rss-free') {
                dateBadge.textContent = `${result.dateDisplay} • Google News / VnExpress (Miễn phí 0 cần Key)`;
            } else {
                dateBadge.textContent = result?.grounded
                    ? `${result.dateDisplay} • Đã đối chiếu nguồn Web`
                    : `${result?.dateDisplay || 'Hôm nay'} • Tổng hợp an toàn`;
            }
        }

        if (items.length === 0) {
            grid.innerHTML =
                '<div class="col-span-full text-xs text-[#5a666c] dark:text-white/60 p-4 text-center rounded-xl bg-white dark:bg-[#0e1419] border border-dashed border-[#c0d4ff] dark:border-[#2c3a66]">Chưa có tin nổi bật nào được trả về, bấm "Cập nhật mới" để thử lại.</div>';
            return;
        }

        const frag = document.createDocumentFragment();
        items.forEach((item, idx) => {
            const card = document.createElement('article');
            card.className =
                'min-w-0 xood-surface rounded-xl p-3.5 flex flex-col justify-between gap-2.5 card-hover';
            const badge = CATEGORY_BADGES[item.category] || CATEGORY_BADGES.lifehack;
            const safeSourcesHtml = (item.sources || [])
                .filter((s) => /^https?:\/\//i.test(s?.url || ''))
                .slice(0, 2)
                .map(
                    (s) =>
                        `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#eef4ff] dark:bg-[#18233d] hover:bg-[#dfeaff] text-[10px] font-semibold text-[#105aff] dark:text-[#709bff] max-w-full truncate"><i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i><span class="truncate">${escapeHtml(s.title)}</span></a>`
                )
                .join('');

            card.innerHTML = `
                <div class="space-y-1.5 min-w-0">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                        <span class="px-2 py-0.5 rounded-md text-[10px] font-bold border ${badge.cls}">${badge.label}</span>
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#dcfce7] dark:bg-emerald-500/15 text-[#16a34a] dark:text-emerald-300">
                            <i class="fa-solid fa-shield-check mr-0.5"></i>An toàn chính sách
                        </span>
                    </div>
                    <h4 class="font-extrabold text-sm text-[#0c1b21] dark:text-white leading-snug">${escapeHtml(item.title)}</h4>
                    <p class="text-xs text-[#5a666c] dark:text-white/70 leading-relaxed">${escapeHtml(item.factSummary)}</p>
                    <p class="text-[10px] font-semibold text-[#8a949a]">
                        <i class="fa-regular fa-newspaper mr-1"></i>Nguồn: ${escapeHtml(item.sourceNote || 'Tổng hợp chính thống')}
                    </p>
                    ${safeSourcesHtml ? `<div class="flex flex-wrap gap-1 pt-0.5">${safeSourcesHtml}</div>` : ''}
                </div>
                <div class="flex items-center gap-2 pt-2 border-t border-[#e6e9ed] dark:border-white/10">
                    <button type="button" data-trend-action="studio" data-trend-idx="${idx}" class="flex-1 h-9 px-3 rounded-xl bg-[#105aff] hover:bg-[#1e31a8] text-white text-xs font-extrabold transition cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
                        <i class="fa-solid fa-clapperboard"></i><span>Dựng Video 2D</span>
                    </button>
                    <button type="button" data-trend-action="save" data-trend-idx="${idx}" class="h-9 px-3.5 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] text-[#0c1b21] dark:text-white/85 text-xs font-bold transition cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0">
                        <i class="fa-solid fa-bookmark text-[#ff5900]"></i><span>Lưu</span>
                    </button>
                </div>
            `;
            frag.appendChild(card);
        });
        grid.innerHTML = '';
        grid.appendChild(frag);
    }

    async function handleFetchDailyTrends({ forceRefresh = false } = {}) {
        const panel = document.getElementById('daily-trends-panel');
        const btnOpen = document.getElementById('btn-fetch-daily-trends');
        const btnRefresh = document.getElementById('btn-refresh-daily-trends');
        const grid = document.getElementById('daily-trends-grid');
        const niche = document.getElementById('daily-trend-niche')?.value || 'all';
        if (panel) panel.classList.remove('hidden');
        if (!grid) {
            App.router.switchTab('trends');
            return;
        }

        if (trendsAbortController) trendsAbortController.abort();
        trendsAbortController = new AbortController();

        if (btnOpen) btnOpen.disabled = true;
        if (btnRefresh) btnRefresh.disabled = true;
        if (grid) {
            grid.innerHTML =
                '<div class="col-span-full p-5 text-center text-xs font-bold text-[#105aff] dark:text-[#709bff]"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Đang tải tin nóng &amp; xu hướng mới nhất hôm nay (từ báo chí / Google Search Free)...</div>';
        }

        try {
            const res = await App.geminiApi.fetchDailyTrendsAndNews({
                niche,
                forceRefresh,
                signal: trendsAbortController.signal
            });
            renderDailyTrends(res);
            App.toast.show(`Đã cập nhật ${res.items.length} tin tức/trend mới nhất hôm nay!`);
        } catch (err) {
            if (err.name === 'AbortError') return;
            if (err.code === 'INVALID_API_KEY') {
                if (grid) {
                    grid.innerHTML =
                        '<div class="col-span-full p-4 text-center text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 rounded-xl">Hãy nhập Gemini API Key để cập nhật tin tức &amp; trend trực tiếp từ Google Search mỗi ngày.</div>';
                }
                App.toast.show(err.message, 'warning', {
                    actionLabel: 'Cài Key',
                    onAction: () => App.modals.openSettingsModal()
                });
            } else {
                if (grid) {
                    grid.innerHTML = `<div class="col-span-full p-4 text-center text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 rounded-xl">${escapeHtml(err.message || 'Không thể tải tin tức hôm nay.')}</div>`;
                }
                App.toast.show(err.message || 'Lỗi tải tin tức hôm nay.', 'error');
            }
        } finally {
            if (btnOpen) btnOpen.disabled = false;
            if (btnRefresh) btnRefresh.disabled = false;
            trendsAbortController = null;
        }
    }

    function init() {
        // Delegated Category Filter clicks
        document.getElementById('category-filter-bar')?.addEventListener('click', (e) => {
            const catBtn = e.target.closest('.cat-btn');
            if (catBtn && catBtn.dataset.cat) {
                App.store.setCategory(catBtn.dataset.cat);
                return;
            }
            if (e.target.closest('#btn-filter-new')) {
                const cur = App.store.getState().onlyNewTemplates;
                App.store.setOnlyNewTemplates(!cur);
            }
        });

        // Debounced Search + restore control values across PJAX swaps
        const searchInput = document.getElementById('library-search');
        if (searchInput) {
            searchInput.value = App.store.getState().searchQuery || '';
            searchInput.addEventListener(
                'input',
                debounce((e) => App.store.setSearchQuery(e.target.value), 180)
            );
        }
        const pageSizeSel = document.getElementById('library-page-size');
        if (pageSizeSel) {
            pageSizeSel.value = String(pageSize);
        }

        // Delegated Template Card actions (works on both library.html & index.html recent grid)
        const handleTemplateCardClick = (e) => {
            const btn = e.target.closest('button[data-action]');
            if (!btn) return;
            const action = btn.dataset.action;
            const id = btn.dataset.id;

            if (action === 'studio') {
                App.videoStudio.openFromTemplate(id);
            } else if (action === 'copy-tpl') {
                const tpl = App.store.getState().templates.find((t) => t.id === id);
                if (!tpl) return;
                const scenes = [tpl.hook, ...(tpl.body || '').split('\n').map((s) => s.replace(/^[•\-]\s*/, '').trim()), tpl.cta].filter(Boolean);
                const post = App.geminiApi?.buildLocalSocialCaption
                    ? App.geminiApi.buildLocalSocialCaption({
                          title: tpl.title,
                          scenes,
                          existingHashtags: tpl.hashtags || ''
                      }).fullPost
                    : [tpl.title, tpl.hook, tpl.cta, tpl.hashtags].filter(Boolean).join('\n\n');
                copyToClipboard(post).then((ok) => {
                    if (ok) {
                        App.toast.show('Đã copy Nội dung + Hashtag! Dán ngay khi đăng Reels nhé.');
                    } else {
                        App.toast.show('Trình duyệt chặn copy tự động, hãy mở Tạo Video AI để copy.', 'warning');
                    }
                });
            } else if (action === 'schedule') {
                App.modals.openScriptModalFromTemplate(id);
            } else if (action === 'delete-tpl') {
                if (App.store.removeTemplate(id)) {
                    App.toast.show('Đã xóa ý tưởng khỏi kho.', 'info');
                }
            }
        };

        document.getElementById('template-grid')?.addEventListener('click', handleTemplateCardClick);
        document.getElementById('home-recent-grid')?.addEventListener('click', handleTemplateCardClick);

        document.getElementById('library-page-controls')?.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-lib-page]');
            if (!btn || btn.disabled) return;
            const nextPage = parseInt(btn.dataset.libPage, 10);
            if (!Number.isFinite(nextPage) || nextPage === currentPage) return;
            currentPage = nextPage;
            render(true);
            document.getElementById('template-grid')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        document.getElementById('library-page-size')?.addEventListener('change', (e) => {
            const val = parseInt(e.target.value, 10);
            if (Number.isFinite(val) && val > 0) {
                pageSize = val;
                currentPage = 1;
                render(true);
            }
        });

        document.getElementById('btn-fetch-daily-trends')?.addEventListener('click', () => handleFetchDailyTrends({ forceRefresh: false }));
        document.getElementById('btn-refresh-daily-trends')?.addEventListener('click', () => handleFetchDailyTrends({ forceRefresh: true }));
        document.getElementById('daily-trend-niche')?.addEventListener('change', () => handleFetchDailyTrends({ forceRefresh: false }));
        document.getElementById('btn-close-trends-panel')?.addEventListener('click', () => {
            App.router.switchBack?.();
        });
        document.getElementById('daily-trends-grid')?.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-trend-action]');
            if (!btn) return;
            const idx = parseInt(btn.dataset.trendIdx, 10);
            const item = cachedTrendItems[idx];
            if (!item) return;
            if (btn.dataset.trendAction === 'studio') {
                App.videoStudio.open({
                    title: item.title,
                    scenes: item.scenes,
                    hashtags: item.hashtags || ''
                });
            } else if (btn.dataset.trendAction === 'save') {
                const body = (item.scenes || []).slice(1, -1).map((s) => `• ${s}`).join('\n') || item.factSummary;
                const cta = (item.scenes || [])[item.scenes.length - 1] || 'Theo dõi để cập nhật tin mới mỗi ngày!';
                const added = App.store.prependTemplates([
                    {
                        title: item.title,
                        category: item.category || 'lifehack',
                        duration: '30s',
                        viralScore: item.viralScore || (item.sourceType === 'gemini-search' ? 'Trend AI' : 'Tin nóng RSS'),
                        hook: item.hook || item.scenes[0] || item.title,
                        body,
                        cta,
                        hashtags: item.hashtags || '#tinnong #reelsvn'
                    }
                ]);
                if (added > 0) App.toast.show('Đã lưu kịch bản tin nóng vào Kho!');
                else App.toast.show('Kịch bản này đã có trong Kho.', 'info');
            }
        });

        document.getElementById('btn-dump-scripts')?.addEventListener('click', () => handleDumpFreshScripts({ isAuto: false }));
        document.getElementById('btn-dump-keyword')?.addEventListener('click', () => {
            const kwInput = document.getElementById('library-custom-topic');
            const kw = kwInput?.value.trim() || '';
            if (!kw) {
                App.toast.show('Hãy nhập từ khóa chủ đề muốn AI tạo kịch bản nhé!', 'warning');
                kwInput?.focus();
                return;
            }
            handleDumpFreshScripts({ isAuto: false });
        });
        document.getElementById('library-custom-topic')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById('btn-dump-keyword')?.click();
            }
        });
        document.getElementById('library-niche-chips')?.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-niche]');
            if (!btn) return;
            const input = document.getElementById('library-custom-topic');
            if (input) {
                input.value = btn.dataset.niche || '';
                input.focus();
            }
            handleDumpFreshScripts({ isAuto: false });
        });
        document.getElementById('btn-clear-templates')?.addEventListener('click', () => {
            App.store.clearTemplates();
            App.toast.show('Đã xóa kho kịch bản cũ!', 'info');
        });

        if (!App.libraryView._subscribed) {
            App.libraryView._subscribed = true;
            App.store.subscribe('apiKey', (st) => {
                if (st.autoDumpOnBoot && document.getElementById('btn-dump-keyword')) {
                    maybeAutoDumpOnBoot();
                }
            });

            App.store.subscribe('templates', () => {
                isDirty = true;
                render(false);
            });

            App.store.subscribe('projects', () => {
                renderRecentProjects();
            });
        }

        document.getElementById('lib-section-tabs')?.addEventListener('click', (e) => {
            const tabBtn = e.target.closest('button[data-lib-tab]');
            if (!tabBtn) return;
            const target = tabBtn.dataset.libTab;
            document.querySelectorAll('#lib-section-tabs button[data-lib-tab]').forEach((b) => {
                const isAct = b.dataset.libTab === target;
                b.className = isAct
                    ? 'h-8 px-3.5 rounded-full text-xs font-bold bg-white dark:bg-[#1d2630] text-[#105aff] dark:text-[#709bff] shadow-sm whitespace-nowrap cursor-pointer'
                    : 'h-8 px-3.5 rounded-full text-xs font-bold text-[#5a666c] dark:text-white/65 hover:text-[#0c1b21] whitespace-nowrap cursor-pointer';
            });
            document.getElementById('lib-panel-scripts')?.classList.toggle('hidden', target !== 'scripts');
            document.getElementById('lib-panel-assets')?.classList.toggle('hidden', target !== 'assets');
            document.getElementById('lib-panel-projects')?.classList.toggle('hidden', target !== 'projects');
            if (target === 'assets') renderAssetsCatalog();
            if (target === 'projects') renderRecentProjects();
        });

        document.getElementById('lib-projects-grid')?.addEventListener('click', (e) => {
            const del = e.target.closest('button[data-del-project]');
            if (del) {
                App.store.removeRecentProject?.(del.dataset.delProject);
                renderRecentProjects();
                return;
            }
            const stBtn = e.target.closest('button[data-open-proj-studio]');
            if (stBtn) {
                const p = (App.store.getState().recentProjects || []).find((x) => x.id === stBtn.dataset.openProjStudio);
                if (p) App.videoStudio.open({ title: p.title, scenes: p.scenes, hashtags: p.hashtags });
                return;
            }
            const edBtn = e.target.closest('button[data-open-proj-editor]');
            if (edBtn) {
                const p = (App.store.getState().recentProjects || []).find((x) => x.id === edBtn.dataset.openProjEditor);
                if (p) App.router.handoffToEditor({ type: 'custom', payload: p });
            }
        });

        isDirty = true;
        lastSignature = '';
        render(true);
        renderAssetsCatalog();
        renderRecentProjects();
        maybeAutoDumpOnBoot();
        if (document.getElementById('daily-trends-grid') && !document.getElementById('template-grid')) {
            ensureTrendsLoaded();
        }
    }

    function renderAssetsCatalog() {
        const grid = document.getElementById('lib-assets-grid');
        if (!grid) return;
        const styles = [
            { id: 'ai-layered-2d', tag: 'RECOMMENDED', icon: 'fa-layer-group', color: 'orange', title: 'Hoạt Hình 2D AI Độc Bản 3 Lớp', desc: 'Tự sinh bối cảnh 3 tầng (Nền trời / Chủ thể động / Tiền cảnh parallax) độc quyền theo từng chủ đề.' },
            { id: 'motion', tag: 'DIRECTOR 2D', icon: 'fa-clapperboard', color: 'blue', title: 'Hoạt Hình 2D Đạo Diễn Nhanh', desc: 'Chuyển cảnh linh hoạt, khớp khẩu hình & nhịp giọng đọc từng câu nói không lặp khung hình.' },
            { id: 'rough-sketch', tag: 'SKETCHBOOK', icon: 'fa-pen-nib', color: 'orange', title: 'Vẽ Tay Sketchbook 2D (Rough.js)', desc: 'Nét vẽ phác thảo tay chân thực trên nền giấy kem, phù hợp chia sẻ kiến thức & tài chính.' },
            { id: 'ui-motion', tag: 'SAAS MOTION', icon: 'fa-window-restore', color: 'blue', title: 'Motion UI AI Hiện Đại', desc: 'Thẻ giao diện kính mờ, con trỏ chuyển động, biểu đồ động chuẩn xu hướng giải thích công nghệ.' },
            { id: '3d-cinema', tag: 'THREE.JS + VRM', icon: 'fa-cubes', color: 'green', title: 'Phim 3D & Avatar VRM Lip-Sync', desc: 'Dựng sân khấu 3D thực thụ bằng Three.js, hỗ trợ tải bất kỳ file nhân vật .VRM nào.' },
            { id: 'ai-cartoon', tag: 'NANO BANANA', icon: 'fa-palette', color: 'blue', title: 'Hoạt Hình Vẽ AI Nano Banana', desc: 'Tranh minh họa AI kết hợp chuyển động Ken Burns mượt mà theo nhịp giọng.' }
        ];
        grid.innerHTML = styles
            .map((s) => {
                const badgeCls = s.color === 'orange'
                    ? 'bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900] border-[#ffe2cc]'
                    : s.color === 'green'
                        ? 'bg-[#dcfce7] dark:bg-emerald-500/20 text-[#16a34a] border-emerald-200'
                        : 'bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] dark:text-[#709bff] border-[#c0d4ff]';
                return `
                    <article class="xood-surface rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 card-hover">
                        <div class="space-y-2.5">
                            <div class="flex items-center justify-between">
                                <div class="w-10 h-10 rounded-xl border flex items-center justify-center ${badgeCls}">
                                    <i class="fa-solid ${s.icon}"></i>
                                </div>
                                <span class="px-2 py-0.5 rounded-md border text-[10px] font-mono font-bold ${badgeCls}">${s.tag}</span>
                            </div>
                            <h3 class="font-extrabold text-sm sm:text-base text-[#0c1b21] dark:text-white">${s.title}</h3>
                            <p class="text-xs text-[#5a666c] dark:text-white/65 leading-relaxed">${s.desc}</p>
                        </div>
                        <div class="pt-3 border-t border-[#e6e9ed] dark:border-white/10 flex items-center gap-2">
                            <a href="studio.html" data-page-link="studio" class="flex-1 h-9 px-3 rounded-xl xood-btn-primary text-xs font-extrabold inline-flex items-center justify-center gap-1.5"><i class="fa-solid fa-film"></i><span>Thử trong Studio</span></a>
                            <a href="video-editor.html" data-page-link="video-editor" class="h-9 px-3 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-xs font-bold inline-flex items-center justify-center">Editor</a>
                        </div>
                    </article>`;
            })
            .join('');
    }

    function renderRecentProjects() {
        const grid = document.getElementById('lib-projects-grid');
        if (!grid) return;
        const projects = App.store.getState().recentProjects || [];
        if (projects.length === 0) {
            grid.innerHTML = `
                <div class="col-span-full xood-surface rounded-2xl border-dashed border-[#d0d5db] dark:border-white/15 p-10 text-center space-y-2.5">
                    <div class="w-12 h-12 rounded-2xl bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] mx-auto flex items-center justify-center text-xl"><i class="fa-solid fa-folder-open"></i></div>
                    <p class="text-sm font-extrabold text-[#0c1b21] dark:text-white">Chưa có dự án video nào được lưu gần đây</p>
                    <p class="text-xs text-[#5a666c] dark:text-white/60">Mỗi khi bạn dựng video trong Studio 2D, Video Editor hoặc Workflow Builder, dự án sẽ tự động lưu tại đây để mở lại nhanh chóng.</p>
                </div>`;
            return;
        }
        grid.innerHTML = projects
            .map(
                (p) => `
                <article class="xood-surface rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 card-hover">
                    <div class="space-y-2">
                        <div class="flex items-center justify-between gap-2 text-[10px] font-mono font-bold">
                            <span class="px-2 py-0.5 rounded-md bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff]">${escapeHtml(p.visualStyle || 'ai-layered-2d')}</span>
                            <div class="flex items-center gap-2 text-[#8a949a]">
                                <span>${(p.scenes || []).length} cảnh ${p.duration ? '· ' + p.duration + 's' : ''}</span>
                                <button type="button" data-del-project="${escapeHtml(p.id)}" class="hover:text-[#dc2626] cursor-pointer"><i class="fa-solid fa-trash"></i></button>
                            </div>
                        </div>
                        <h3 class="font-extrabold text-sm text-[#0c1b21] dark:text-white line-clamp-2">${escapeHtml(p.title)}</h3>
                        <p class="text-xs text-[#5a666c] dark:text-white/65 line-clamp-2 bg-[#f7f9fc] dark:bg-[#1d2630] p-2.5 rounded-xl">${escapeHtml((p.scenes || [])[0] || '')}</p>
                    </div>
                    <div class="pt-3 border-t border-[#e6e9ed] dark:border-white/10 grid grid-cols-2 gap-2">
                        <button type="button" data-open-proj-studio="${escapeHtml(p.id)}" class="h-9 px-3 rounded-xl xood-btn-primary text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"><i class="fa-solid fa-film"></i><span>Mở Studio</span></button>
                        <button type="button" data-open-proj-editor="${escapeHtml(p.id)}" class="h-9 px-3 rounded-xl bg-[#0c1b21] hover:bg-[#1f2c33] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer"><i class="fa-solid fa-sliders"></i><span>Timeline</span></button>
                    </div>
                </article>`
            )
            .join('');
    }

    function ensureTrendsLoaded() {
        const grid = document.getElementById('daily-trends-grid');
        if (!cachedTrendItems || cachedTrendItems.length === 0 || (grid && grid.children.length === 0)) {
            handleFetchDailyTrends({ forceRefresh: false });
        }
    }

    App.libraryView = { init, render, maybeAutoDumpOnBoot, ensureTrendsLoaded };
})(window);

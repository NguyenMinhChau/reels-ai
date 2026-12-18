/* ==========================================================================
   Planner Workspace — Lịch Đăng 2×6 & Analytics 30 Ngày (SPA View)
   - Single-pass batch scheduling via App.store.batchUpsertUserScripts (0 N-render loops)
   - Fine-grained dirty signature check so unchanged views never repaint
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const {
        escapeHtml,
        formatDateTimeVN,
        formatCompactNumber,
        copyToClipboard,
        getDefaultTomorrowSchedule,
        buildWeeklyScheduleSlots
    } = App.utils;

    let initialized = false;
    let lastSignature = '';

    function renderAnalytics(scripts) {
        const panel = document.getElementById('pl-analytics-panel');
        if (!panel) return;
        const published = scripts.filter((s) => s.status === 'published');
        if (published.length === 0) {
            panel.innerHTML = `<p class="text-xs text-[#57534e] dark:text-white/65">Chuyển video sang cột <strong>Đã đăng</strong> và bấm <strong>Số liệu</strong> để theo dõi View, Watch Time &amp; Follow theo từng Series sau 30 ngày.</p>`;
            return;
        }
        const groups = new Map();
        published.forEach((s) => {
            const key = (s.seriesTitle || s.format || 'Video Lẻ').trim();
            if (!groups.has(key)) groups.set(key, { name: key, videos: 0, views: 0, follows: 0, watchSum: 0 });
            const g = groups.get(key);
            g.videos++;
            g.views += Number(s.metrics?.views) || 0;
            g.follows += Number(s.metrics?.followsGained) || 0;
            g.watchSum += Number(s.metrics?.watchTimeSec) || 0;
        });
        const sorted = Array.from(groups.values()).sort((a, b) => b.views - a.views);
        panel.innerHTML = sorted
            .map((g, idx) => `
                <div class="p-3 rounded-xl border ${idx === 0 ? 'border-[#facc15] bg-[#fff8dc] dark:bg-[#2a2212]' : 'border-[#e7dbc6] dark:border-white/10 bg-[#fdf6e9] dark:bg-[#1e1a16]'} flex flex-wrap items-center justify-between gap-2">
                    <div class="text-xs font-extrabold text-[#1c1917] dark:text-white">${idx === 0 ? '🏆 ' : ''}${escapeHtml(g.name)} <span class="font-mono text-[#78716c]">(${g.videos} bài)</span></div>
                    <div class="flex items-center gap-3 text-[11px] font-mono font-bold text-[#1c1917] dark:text-[#fde047]">
                        <span>👁️ ${formatCompactNumber(g.views)}</span>
                        <span>⏱️ ${Math.round(g.watchSum / Math.max(1, g.videos))}s TB</span>
                        <span>➕ ${formatCompactNumber(g.follows)} follow</span>
                    </div>
                </div>`)
            .join('');
    }

    function render(force = false) {
        const container = document.getElementById('spa-view-planner');
        if (!container) return;
        const state = App.store.getState();
        const scripts = state.userScripts || [];
        const sig = JSON.stringify(scripts.map((s) => `${s.id}:${s.status}:${s.schedule}:${s.metrics?.views || 0}`));
        if (!force && sig === lastSignature) return;
        lastSignature = sig;

        const cols = {
            idea: document.getElementById('pl-col-idea'),
            scheduled: document.getElementById('pl-col-scheduled'),
            published: document.getElementById('pl-col-published')
        };

        ['idea', 'scheduled', 'published'].forEach((status) => {
            const listEl = cols[status];
            if (!listEl) return;
            const items = scripts.filter((s) => (s.status || 'idea') === status);
            const cnt = document.getElementById(`pl-count-${status}`);
            if (cnt) cnt.textContent = String(items.length);

            if (items.length === 0) {
                listEl.innerHTML = `<div class="p-5 text-center rounded-xl border border-dashed border-[#d6c9b2] dark:border-white/15 text-xs text-[#78716c]">Chưa có nội dung ở cột này</div>`;
                return;
            }

            const frag = document.createDocumentFragment();
            items.forEach((item) => {
                const card = document.createElement('article');
                card.className = 'min-w-0 p-3 rounded-2xl bg-[#fffdf8] dark:bg-[#241f1a] border border-[#e7dbc6] dark:border-[#facc15]/20 space-y-2 shadow-sm';
                const ratioTag = item.aspectRatio ? `<span class="px-1.5 py-0.5 rounded bg-[#fff8dc] dark:bg-[#3a2f14] text-[#1c1917] dark:text-[#fde047] font-mono font-bold text-[10px] border border-[#facc15]/80">${escapeHtml(item.aspectRatio)}</span>` : '';
                const fmtTag = item.format ? `<span class="px-1.5 py-0.5 rounded bg-[#fff4e6] dark:bg-[#3a2012] text-[#c2410c] dark:text-[#fdba74] font-mono font-bold text-[10px]">${escapeHtml(item.format)}</span>` : '';
                const metricsHtml = item.metrics && (item.metrics.views > 0 || item.metrics.followsGained > 0)
                    ? `<div class="text-[10px] font-mono font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-500/30 px-2 py-1 rounded-lg">👁️ ${formatCompactNumber(item.metrics.views)} · ⏱️ ${Math.round(item.metrics.watchTimeSec || 0)}s · ➕ ${formatCompactNumber(item.metrics.followsGained)}</div>`
                    : '';

                card.innerHTML = `
                    <div class="flex items-start justify-between gap-2 min-w-0">
                        <div class="min-w-0 flex-1 space-y-1">
                            <div class="flex items-center gap-1 flex-wrap">${fmtTag}${ratioTag}</div>
                            <h4 class="font-extrabold text-xs sm:text-sm text-[#1c1917] dark:text-[#fffdf8] line-clamp-2 break-words">${escapeHtml(item.title)}</h4>
                        </div>
                        <button type="button" data-pl-del="${escapeHtml(item.id)}" class="text-[#78716c] dark:text-[#f5e6d3]/60 hover:text-rose-600 cursor-pointer shrink-0 p-1"><i class="fa-solid fa-trash text-xs"></i></button>
                    </div>
                    <p class="text-[11px] text-[#57534e] dark:text-[#f5e6d3]/85 line-clamp-2 break-words bg-[#fdf6e9] dark:bg-[#161310] p-2 rounded-lg border border-[#e7dbc6]/70 dark:border-white/10">"${escapeHtml(item.hook || '')}"</p>
                    <div class="text-[10px] font-mono text-[#57534e] dark:text-[#f5e6d3]/75"><i class="fa-regular fa-clock mr-1 text-[#ea580c]"></i>${escapeHtml(formatDateTimeVN(item.schedule))}</div>
                    ${metricsHtml}
                    <div class="pt-2 border-t border-[#e7dbc6] dark:border-white/10 flex items-center justify-between gap-1.5 flex-wrap">
                        <div class="flex items-center gap-1">
                            <button type="button" data-pl-studio="${escapeHtml(item.id)}" class="h-7 px-2.5 rounded-lg bg-[#facc15] text-[#1c1917] border border-[#1c1917] text-[11px] font-extrabold cursor-pointer whitespace-nowrap">Mở Xưởng</button>
                            <button type="button" data-pl-copy="${escapeHtml(item.id)}" class="h-7 px-2 rounded-lg bg-[#fdf6e9] dark:bg-[#1e1a16] text-[#1c1917] dark:text-[#f5e6d3] border border-[#d6c6ac] dark:border-white/20 text-[11px] font-bold cursor-pointer"><i class="fa-regular fa-copy"></i></button>
                        </div>
                        <div class="flex items-center gap-1">
                            ${status !== 'published' ? `<button type="button" data-pl-move="${escapeHtml(item.id)}" data-next="${status === 'idea' ? 'scheduled' : 'published'}" class="h-7 px-2.5 rounded-lg xood-btn-ink text-[10px] font-extrabold cursor-pointer whitespace-nowrap">${status === 'idea' ? 'Lên lịch →' : 'Đã đăng ✓'}</button>` : `<button type="button" data-pl-metrics="${escapeHtml(item.id)}" class="h-7 px-2.5 rounded-lg bg-[#fff4e6] dark:bg-[#3a2012] text-[#c2410c] dark:text-[#fdba74] border border-[#fdba74] dark:border-[#ea580c]/50 text-[10px] font-bold cursor-pointer whitespace-nowrap">📊 Số liệu</button>`}
                        </div>
                    </div>
                `;
                frag.appendChild(card);
            });
            listEl.innerHTML = '';
            listEl.appendChild(frag);
        });

        renderAnalytics(scripts);
    }

    function init() {
        if (initialized) return;
        initialized = true;

        document.getElementById('btn-pl-auto-2x6')?.addEventListener('click', () => {
            const scripts = App.store.getState().userScripts || [];
            const pending = scripts.filter((s) => s.status !== 'published');
            if (pending.length === 0) {
                App.toast.show('Không có bài chờ đăng nào để xếp lịch.', 'info');
                return;
            }
            const cadence = App.brandKit?.getActiveProfile?.()?.scheduleCadence || { slots: ['11:30', '20:00'], restDay: 0 };
            const slots = buildWeeklyScheduleSlots(getDefaultTomorrowSchedule(11, 30), pending.length, cadence);
            const batch = pending.map((s, idx) => ({
                ...s,
                status: 'scheduled',
                schedule: slots[idx] || s.schedule
            }));
            App.store.batchUpsertUserScripts(batch);
            App.toast.show(`Đã xếp lịch ${batch.length} bài chuẩn 2 bài/ngày × 6 ngày/tuần (1 write, 0 giật)!`);
        });

        document.getElementById('pl-board')?.addEventListener('click', async (e) => {
            const del = e.target.closest('button[data-pl-del]');
            if (del) {
                App.store.deleteUserScript(del.dataset.plDel);
                return;
            }
            const mv = e.target.closest('button[data-pl-move]');
            if (mv) {
                App.store.moveScriptStatus(mv.dataset.plMove, mv.dataset.next);
                return;
            }
            const st = e.target.closest('button[data-pl-studio]');
            if (st) {
                const item = (App.store.getState().userScripts || []).find((x) => x.id === st.dataset.plStudio);
                if (item) App.studioWorkspace?.openPayloadFromStore?.(item);
                return;
            }
            const cp = e.target.closest('button[data-pl-copy]');
            if (cp) {
                const item = (App.store.getState().userScripts || []).find((x) => x.id === cp.dataset.plCopy);
                if (item) {
                    await copyToClipboard([item.hook, item.body, item.cta, item.hashtags].filter(Boolean).join('\n\n'));
                    App.toast.show('Đã copy nội dung bài đăng!');
                }
                return;
            }
            const mt = e.target.closest('button[data-pl-metrics]');
            if (mt) {
                const id = mt.dataset.plMetrics;
                const item = (App.store.getState().userScripts || []).find((x) => x.id === id);
                if (!item) return;
                const modal = document.getElementById('pl-metrics-modal');
                if (!modal) return;
                document.getElementById('pl-metrics-id').value = id;
                document.getElementById('pl-metrics-title').textContent = item.title || '';
                document.getElementById('pl-metrics-views').value = String(item.metrics?.views ?? 0);
                document.getElementById('pl-metrics-follows').value = String(item.metrics?.followsGained ?? 0);
                document.getElementById('pl-metrics-watch').value = String(item.metrics?.watchTimeSec ?? 0);
                modal.classList.remove('hidden');
            }
        });

        const closeMetricsModal = () => document.getElementById('pl-metrics-modal')?.classList.add('hidden');
        document.getElementById('btn-pl-metrics-close')?.addEventListener('click', closeMetricsModal);
        document.getElementById('btn-pl-metrics-cancel')?.addEventListener('click', closeMetricsModal);
        document.getElementById('pl-metrics-modal')?.addEventListener('click', (e) => {
            if (e.target.id === 'pl-metrics-modal') closeMetricsModal();
        });
        document.getElementById('pl-metrics-form')?.addEventListener('submit', (e) => {
            e.preventDefault();
            const id = document.getElementById('pl-metrics-id')?.value || '';
            if (!id) return;
            App.store.updateScriptMetrics(id, {
                views: Number(document.getElementById('pl-metrics-views')?.value) || 0,
                followsGained: Number(document.getElementById('pl-metrics-follows')?.value) || 0,
                watchTimeSec: Number(document.getElementById('pl-metrics-watch')?.value) || 0
            });
            closeMetricsModal();
            App.toast.show('Đã cập nhật số liệu Series Analytics!');
        });

        App.store.subscribe('scripts', () => render(false));
        render(true);
    }

    App.plannerWorkspace = { init, render };
})(window);

/* ==========================================================================
   Zero-Reload SPA Router & Header Controller — Chuyện Gì Cũng Kể
   - Switches tabs by toggling .hidden on persistent panes (0 DOM rebuilds, 0 listener leaks)
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { GOAL_TARGETS } = App.CONFIG;
    const { formatCompactNumber } = App.utils;

    const VALID_TABS = new Set(['studio', 'planner', 'brand']);
    let currentTab = 'studio';

    function navigate(tabName) {
        const next = VALID_TABS.has(tabName) ? tabName : 'studio';
        currentTab = next;

        document.querySelectorAll('[data-spa-view]').forEach((pane) => {
            pane.classList.toggle('hidden', pane.dataset.spaView !== next);
        });

        document.querySelectorAll('[data-spa-nav]').forEach((btn) => {
            const act = btn.dataset.spaNav === next;
            btn.className = act
                ? 'h-9 px-3.5 rounded-full bg-gradient-to-r from-[#facc15] to-[#fbbf24] text-[#181412] border-2 border-[#181412] shadow-[2px_2px_0_#181412] text-xs font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition shrink-0'
                : 'h-9 px-3.5 rounded-full bg-[#fffaf0] dark:bg-[#26201b] text-[#181412] dark:text-[#f5e6d3] border border-[#e2cfa9] dark:border-[#facc15]/25 hover:border-[#ff5a1f] dark:hover:border-[#facc15] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition shrink-0';
        });

        if (next === 'planner') App.plannerWorkspace?.render?.(false);
        if (next === 'brand') App.brandWorkspace?.syncForm?.();

        try {
            if (global.location.hash !== `#${next}`) {
                global.history.replaceState(null, '', `#${next}`);
            }
        } catch (_) {}
    }

    function updateHeaderStatus() {
        const st = App.store.getState();
        const hasClientKey = Boolean(st.apiKey?.trim() || st.proxyUrl?.trim());
        const hasVercelProxy = !hasClientKey && Boolean(App.geminiApi?.isRemoteHttpOrigin?.());
        const badge = document.getElementById('spa-api-badge');
        if (badge) {
            const isReady = hasClientKey || hasVercelProxy;
            badge.className = isReady
                ? 'h-8 px-3 rounded-full bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-300 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1.5 cursor-pointer'
                : 'h-8 px-3 rounded-full bg-[#fff4e6] dark:bg-[#2a1c12] border border-[#fdba74] text-[11px] font-bold text-[#ea580c] inline-flex items-center gap-1.5 cursor-pointer';
            const label = hasClientKey ? 'API Key OK' : hasVercelProxy ? 'Vercel $0 Ready' : 'Cài API Key';
            badge.innerHTML = `<span class="w-2 h-2 rounded-full ${isReady ? 'bg-emerald-500' : 'bg-[#ea580c]'}"></span><span>${label}</span>`;
        }

        const viewPct = Math.min(100, Math.round(((st.userGoals?.views || 0) / GOAL_TARGETS.VIEWS) * 100));
        const flwPct = Math.min(100, Math.round(((st.userGoals?.follows || 0) / GOAL_TARGETS.FOLLOWS) * 100));
        const gEl = document.getElementById('spa-goal-pill');
        if (gEl) {
            gEl.textContent = `🎯 ${formatCompactNumber(st.userGoals?.views || 0)}/1M (${viewPct}%) • ${formatCompactNumber(st.userGoals?.follows || 0)}/5K (${flwPct}%)`;
        }

        const plCnt = document.getElementById('spa-planner-badge');
        if (plCnt) {
            plCnt.textContent = String((st.userScripts || []).length);
        }
    }

    function applyTheme(theme) {
        const isDark = theme === 'dark';
        document.documentElement.classList.toggle('dark', isDark);
        const ico = document.getElementById('spa-theme-icon');
        if (ico) ico.className = isDark ? 'fa-solid fa-sun text-xs' : 'fa-solid fa-moon text-xs';
    }

    function openBrandLightbox(src, title) {
        const modal = document.getElementById('brand-lightbox-modal');
        const img = document.getElementById('brand-lightbox-img');
        const titleEl = document.getElementById('brand-lightbox-title');
        if (!modal || !img || !src) return;
        img.src = src;
        img.alt = title || 'Xem chi tiết ảnh thương hiệu';
        if (titleEl) titleEl.textContent = title || 'Xem chi tiết ảnh';
        modal.classList.remove('hidden');
    }

    function closeBrandLightbox() {
        const modal = document.getElementById('brand-lightbox-modal');
        if (!modal || modal.classList.contains('hidden')) return;
        modal.classList.add('hidden');
        const img = document.getElementById('brand-lightbox-img');
        if (img) img.removeAttribute('src');
    }

    function init() {
        applyTheme(App.store.getState().theme || 'light');
        updateHeaderStatus();

        App.studioWorkspace?.init?.();
        App.plannerWorkspace?.init?.();
        App.brandWorkspace?.init?.();

        document.addEventListener('click', (e) => {
            const navBtn = e.target.closest('[data-spa-nav]');
            if (navBtn) {
                navigate(navBtn.dataset.spaNav);
                return;
            }
            const lbTrigger = e.target.closest('[data-lightbox-img]');
            if (lbTrigger) {
                openBrandLightbox(lbTrigger.dataset.lightboxImg, lbTrigger.dataset.lightboxTitle);
            }
        });

        document.getElementById('btn-brand-lightbox-close')?.addEventListener('click', closeBrandLightbox);
        document.getElementById('brand-lightbox-modal')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) closeBrandLightbox();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeBrandLightbox();
        });

        document.getElementById('btn-spa-theme')?.addEventListener('click', () => {
            const cur = App.store.getState().theme === 'dark' ? 'light' : 'dark';
            App.store.setTheme(cur);
        });
        document.getElementById('spa-api-badge')?.addEventListener('click', () => navigate('brand'));
        document.getElementById('spa-goal-pill')?.addEventListener('click', () => navigate('planner'));

        App.store.subscribe('theme', (st) => applyTheme(st.theme));
        App.store.subscribe('apiKey', updateHeaderStatus);
        App.store.subscribe('goals', updateHeaderStatus);
        App.store.subscribe('scripts', updateHeaderStatus);

        const initialHash = String(global.location.hash || '').replace(/^#/, '');
        navigate(VALID_TABS.has(initialHash) ? initialHash : 'studio');
    }

    document.addEventListener('DOMContentLoaded', init);
    App.spaRouter = { navigate };
})(window);

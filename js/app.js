/* ==========================================================================
   Application Bootstrap, Zero-Lag PJAX Page Router & Cross-Page Handoffs
   - Uses smooth in-place DOM swap + hover prefetch on http(s):// (0 flicker!)
   - Falls back automatically to clean multi-page links when opened on file://
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});

    const PAGE_URLS = {
        home: 'index.html',
        tools: 'tools.html',
        builder: 'builder.html',
        studio: 'studio.html',
        'video-editor': 'video-editor.html',
        library: 'library.html',
        trends: 'trends.html',
        series: 'series.html',
        planner: 'planner.html',
        guide: 'guide.html',
        settings: 'settings.html'
    };

    const PAGE_TITLES = {
        home: 'Trang chủ (AI Pilot)',
        tools: 'AI Creative Tools Hub',
        builder: 'Workflow Node Builder',
        studio: 'Studio Video 2D',
        'video-editor': 'Timeline Video Editor',
        library: 'Thư viện Kịch Bản & Assets',
        trends: 'Radar Tin Hot & Trend',
        series: 'Chuỗi Seri Phim',
        planner: 'Lịch Đăng Reels',
        guide: 'Thuật Toán 1M View',
        settings: 'Cài Đặt AI & Sao Lưu'
    };

    const URL_TO_PAGE = Object.fromEntries(Object.entries(PAGE_URLS).map(([k, v]) => [v, k]));
    const PENDING_STUDIO_KEY = 'reels_studio_pending_video';
    const PENDING_EDITOR_KEY = 'reels_editor_pending_video';

    const pageCache = new Map();
    const inflightFetch = new Map();
    const loadedScriptSrcs = new Set();
    let isNavigating = false;
    let bootListenersBound = false;

    function supportsSoftNavigation() {
        return typeof window !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:');
    }

    function getCurrentPageKey() {
        const key = document.body?.dataset?.page || 'home';
        return PAGE_URLS[key] ? key : 'home';
    }

    function applyTheme(theme) {
        const isDark = theme === 'dark';
        document.documentElement.classList.toggle('dark', isDark);
        const icon = document.getElementById('theme-toggle-icon');
        if (icon) {
            icon.className = isDark ? 'fa-solid fa-sun text-[#ff7a33]' : 'fa-solid fa-moon text-[#5a666c]';
        }
    }

    async function fetchPageHtml(url) {
        if (pageCache.has(url)) return pageCache.get(url);
        if (inflightFetch.has(url)) return inflightFetch.get(url);
        const p = fetch(url, { credentials: 'same-origin' })
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.text();
            })
            .then((html) => {
                pageCache.set(url, html);
                inflightFetch.delete(url);
                return html;
            })
            .catch((err) => {
                inflightFetch.delete(url);
                throw err;
            });
        inflightFetch.set(url, p);
        return p;
    }

    function prefetchPage(pageOrUrl) {
        if (!supportsSoftNavigation()) return;
        const url = PAGE_URLS[pageOrUrl] || pageOrUrl;
        if (!url || pageCache.has(url)) return;
        fetchPageHtml(url).catch(() => {});
    }

    function collectLoadedScripts() {
        document.querySelectorAll('script[src]').forEach((s) => {
            const raw = s.getAttribute('src');
            if (raw) loadedScriptSrcs.add(raw);
        });
    }

    function loadScriptSequential(src) {
        if (!src || loadedScriptSrcs.has(src)) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.async = false;
            s.onload = () => {
                loadedScriptSrcs.add(src);
                resolve();
            };
            s.onerror = () => reject(new Error(`Failed to load ${src}`));
            document.head.appendChild(s);
        });
    }

    function initCurrentPageModules() {
        document.querySelectorAll('[data-back-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = btn.getAttribute('data-back-tab');
                if (target && PAGE_URLS[target]) switchTab(target);
                else switchBack();
            });
        });

        // Re-bind settings page elements if present
        App.modals?.bindSettingsPage?.();

        if (App.libraryView && (document.getElementById('template-grid') || document.getElementById('home-recent-grid') || document.getElementById('daily-trends-grid') || document.getElementById('btn-dump-keyword'))) {
            App.libraryView.init();
        }
        if (App.plannerView && document.getElementById('planner-board')) {
            App.plannerView.init();
        }
        if (App.videoStudio && document.getElementById('reels-canvas')) {
            App.videoStudio.init();
            App.videoStudio.ensureWorkspaceReady?.();
        }
        if (App.seriesModal && document.getElementById('series-topic-input')) {
            App.seriesModal.init();
            App.seriesModal.ensureReady?.();
        }
        if (App.toolsHub && document.getElementById('tools-hub-grid')) {
            App.toolsHub.init();
        }
        if (App.workflowBuilder && document.getElementById('wb-canvas')) {
            App.workflowBuilder.init();
        }
        if (App.videoEditor && document.getElementById('ve-canvas')) {
            App.videoEditor.init();
        }
    }

    async function softNavigateToUrl(url, { pushHistory = true } = {}) {
        if (!supportsSoftNavigation() || isNavigating) {
            global.location.href = url;
            return;
        }
        isNavigating = true;
        try {
            App.mediaEngine?.stopPlayback?.();
            App.videoStudio?.abortActiveTasks?.();
            const htmlText = await fetchPageHtml(url);
            const doc = new DOMParser().parseFromString(htmlText, 'text/html');
            const newMain = doc.getElementById('page-main');
            const curMain = document.getElementById('page-main');
            if (!newMain || !curMain) {
                global.location.href = url;
                return;
            }

            // Load any page-specific scripts required by destination page
            const neededSrcs = Array.from(doc.querySelectorAll('script[src]'))
                .map((s) => s.getAttribute('src'))
                .filter((src) => src && !src.includes('cdn.tailwindcss.com') && !loadedScriptSrcs.has(src));

            for (const src of neededSrcs) {
                await loadScriptSequential(src);
            }

            const newPageKey = doc.body?.dataset?.page || URL_TO_PAGE[url] || 'home';
            document.title = doc.title || document.title;

            // Swap main contents cleanly without touching sticky topbar/sidebar
            curMain.innerHTML = newMain.innerHTML;
            curMain.classList.remove('xood-page-enter');
            void curMain.offsetWidth;
            curMain.classList.add('xood-page-enter');

            if (pushHistory) {
                global.history.pushState({ url, pageKey: newPageKey }, '', url);
            }

            App.shell?.setActivePage(newPageKey, PAGE_TITLES[newPageKey] || '');
            initCurrentPageModules();

            if (typeof global.scrollTo === 'function') {
                global.scrollTo({ top: 0, behavior: 'instant' });
            }
        } catch (err) {
            console.warn('Soft navigation fallback:', err);
            global.location.href = url;
        } finally {
            isNavigating = false;
        }
    }

    function switchTab(tabName) {
        const target = PAGE_URLS[tabName];
        if (!target) return;
        if (getCurrentPageKey() === tabName) return;
        if (supportsSoftNavigation()) {
            softNavigateToUrl(target, { pushHistory: true });
        } else {
            global.location.href = target;
        }
    }

    function switchBack() {
        if (supportsSoftNavigation() && global.history?.length > 1) {
            global.history.back();
        } else if (typeof global.history !== 'undefined' && global.history.length > 1 && document.referrer) {
            global.history.back();
        } else {
            switchTab('home');
        }
    }

    function handoffToStudio(payload) {
        try {
            global.sessionStorage.setItem(PENDING_STUDIO_KEY, JSON.stringify(payload || {}));
        } catch (e) {}
        switchTab('studio');
    }

    function consumeStudioHandoff() {
        try {
            const raw = global.sessionStorage.getItem(PENDING_STUDIO_KEY);
            if (!raw) return null;
            global.sessionStorage.removeItem(PENDING_STUDIO_KEY);
            return JSON.parse(raw);
        } catch (e) {
            return null;
        }
    }

    function handoffToEditor(payload) {
        try {
            global.sessionStorage.setItem(PENDING_EDITOR_KEY, JSON.stringify(payload || {}));
        } catch (e) {}
        switchTab('video-editor');
    }

    function consumeEditorHandoff() {
        try {
            const raw = global.sessionStorage.getItem(PENDING_EDITOR_KEY);
            if (!raw) return null;
            global.sessionStorage.removeItem(PENDING_EDITOR_KEY);
            return JSON.parse(raw);
        } catch (e) {
            return null;
        }
    }

    function ensureCrossPageStudioProxy() {
        if (App.videoStudio) return;
        App.videoStudio = {
            open(payload) {
                handoffToStudio({ type: 'custom', payload });
            },
            openFromTemplate(templateId) {
                handoffToStudio({ type: 'template', templateId });
            },
            openFromUserScript(userScriptId) {
                handoffToStudio({ type: 'userScript', userScriptId });
            },
            openFromScratch() {
                try {
                    global.sessionStorage.removeItem(PENDING_STUDIO_KEY);
                } catch (e) {}
                switchTab('studio');
            },
            close() {
                switchBack();
            }
        };
    }

    function init() {
        const pageKey = getCurrentPageKey();
        collectLoadedScripts();

        if (App.shell) {
            App.shell.mount(pageKey, PAGE_TITLES[pageKey] || '');
        }

        applyTheme(App.store.getState().theme);

        if (!bootListenersBound) {
            bootListenersBound = true;
            App.store.subscribe('theme', (state) => applyTheme(state.theme));

            document.getElementById('btn-toggle-theme')?.addEventListener('click', () => {
                const next = App.store.getState().theme === 'dark' ? 'light' : 'dark';
                App.store.setTheme(next);
            });

            // Cache current page immediately for zero-lag Back button
            if (supportsSoftNavigation()) {
                const curFile = PAGE_URLS[pageKey];
                if (curFile) pageCache.set(curFile, document.documentElement.outerHTML);

                // Hover/touch prefetch on internal links
                document.addEventListener('pointerover', (e) => {
                    const link = e.target.closest('a[data-page-link]');
                    if (link) prefetchPage(link.getAttribute('href'));
                }, { passive: true });

                // Zero-flicker PJAX click handler
                document.addEventListener('click', (e) => {
                    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    const link = e.target.closest('a[href]');
                    if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
                    const href = link.getAttribute('href') || '';
                    const cleanFile = href.split('#')[0].split('?')[0];
                    if (URL_TO_PAGE[cleanFile]) {
                        e.preventDefault();
                        if (cleanFile === PAGE_URLS[getCurrentPageKey()]) return;
                        softNavigateToUrl(cleanFile, { pushHistory: true });
                    }
                });

                global.addEventListener('popstate', () => {
                    const file = location.pathname.split('/').pop() || 'index.html';
                    if (URL_TO_PAGE[file]) {
                        softNavigateToUrl(file, { pushHistory: false });
                    }
                });
            }
        }

        ensureCrossPageStudioProxy();
        App.modals.init();
        initCurrentPageModules();
    }

    App.router = { switchTab, switchBack, handoffToStudio, consumeStudioHandoff, handoffToEditor, consumeEditorHandoff, prefetchPage, PAGE_URLS };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(window);

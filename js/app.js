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
    const loadingScriptPromises = new Map();
    let memoryPendingStudio = null;
    let memoryPendingEditor = null;
    let activeNavSeq = 0;
    let navLoaderEl = null;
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

    function setNavLoading(active) {
        if (typeof document === 'undefined' || !document.body) return;
        if (!navLoaderEl) {
            navLoaderEl = document.createElement('div');
            navLoaderEl.id = 'xood-nav-progress';
            navLoaderEl.className = 'fixed top-0 left-0 h-[3px] bg-[#105aff] z-[90] pointer-events-none transition-all duration-150 opacity-0';
            navLoaderEl.style.width = '0%';
            document.body.appendChild(navLoaderEl);
        }
        if (active) {
            navLoaderEl.style.opacity = '1';
            navLoaderEl.style.width = '68%';
        } else {
            navLoaderEl.style.width = '100%';
            setTimeout(() => {
                if (navLoaderEl) {
                    navLoaderEl.style.opacity = '0';
                    navLoaderEl.style.width = '0%';
                }
            }, 140);
        }
    }

    function parsePagePayload(url, htmlText) {
        const doc = new DOMParser().parseFromString(htmlText, 'text/html');
        const mainEl = doc.getElementById('page-main');
        const localScripts = Array.from(doc.querySelectorAll('script[src]'))
            .map((s) => s.getAttribute('src'))
            .filter((src) => src && !/^https?:\/\//i.test(src));
        return {
            title: doc.title || document.title,
            mainHtml: mainEl ? mainEl.innerHTML : null,
            pageKey: doc.body?.dataset?.page || URL_TO_PAGE[url] || 'home',
            localScripts
        };
    }

    async function fetchPageData(url) {
        if (pageCache.has(url)) return pageCache.get(url);
        if (inflightFetch.has(url)) return inflightFetch.get(url);
        const p = fetch(url, { credentials: 'same-origin' })
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.text();
            })
            .then((html) => {
                const parsed = parsePagePayload(url, html);
                pageCache.set(url, parsed);
                inflightFetch.delete(url);
                return parsed;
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
        fetchPageData(url).catch(() => {});
    }

    function collectLoadedScripts() {
        document.querySelectorAll('script[src]').forEach((s) => {
            const raw = s.getAttribute('src');
            if (raw) loadedScriptSrcs.add(raw);
        });
    }

    // Loads missing local page modules in parallel while preserving execution order via async=false
    function loadScriptsBatch(srcs) {
        const needed = (srcs || []).filter((src) => src && !loadedScriptSrcs.has(src));
        if (needed.length === 0) return Promise.resolve();
        return Promise.all(
            needed.map((src) => {
                if (loadingScriptPromises.has(src)) {
                    return loadingScriptPromises.get(src);
                }
                const promise = new Promise((resolve, reject) => {
                    const s = document.createElement('script');
                    s.src = src;
                    s.async = false;
                    s.onload = () => {
                        loadedScriptSrcs.add(src);
                        loadingScriptPromises.delete(src);
                        resolve();
                    };
                    s.onerror = () => {
                        loadingScriptPromises.delete(src);
                        reject(new Error(`Failed to load ${src}`));
                    };
                    document.head.appendChild(s);
                });
                loadingScriptPromises.set(src, promise);
                return promise;
            })
        );
    }

    function initCurrentPageModules() {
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
        if (!supportsSoftNavigation()) {
            global.location.href = url;
            return;
        }
        const myNavId = ++activeNavSeq;
        const fromCache = pageCache.has(url);
        if (!fromCache) setNavLoading(true);
        try {
            App.mediaEngine?.stopPlayback?.();
            App.videoStudio?.abortActiveTasks?.();
            const pageData = await fetchPageData(url);
            if (myNavId !== activeNavSeq) return;

            const curMain = document.getElementById('page-main');
            if (!pageData || pageData.mainHtml === null || !curMain) {
                global.location.href = url;
                return;
            }

            // Load missing local modules in parallel (external optional CDNs load lazily when needed)
            await loadScriptsBatch(pageData.localScripts);
            if (myNavId !== activeNavSeq) return;

            document.title = pageData.title || document.title;
            curMain.innerHTML = pageData.mainHtml;

            if (pushHistory) {
                global.history.pushState({ url, pageKey: pageData.pageKey }, '', url);
            }

            App.shell?.setActivePage(pageData.pageKey, PAGE_TITLES[pageData.pageKey] || '');
            initCurrentPageModules();

            if (typeof global.scrollTo === 'function') {
                global.scrollTo({ top: 0, behavior: 'auto' });
            }
        } catch (err) {
            if (myNavId === activeNavSeq) {
                console.warn('Soft navigation fallback:', err);
                global.location.href = url;
            }
        } finally {
            if (myNavId === activeNavSeq) {
                setNavLoading(false);
            }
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

    function clearStudioHandoff() {
        memoryPendingStudio = null;
        try {
            global.sessionStorage.removeItem(PENDING_STUDIO_KEY);
        } catch (e) {}
        try {
            global.localStorage.removeItem(PENDING_STUDIO_KEY);
        } catch (e) {}
    }

    function handoffToStudio(payload) {
        const record = Object.assign({ _ts: Date.now() }, payload || {});
        memoryPendingStudio = record;
        const raw = JSON.stringify(record);
        try {
            global.sessionStorage.setItem(PENDING_STUDIO_KEY, raw);
        } catch (e) {}
        try {
            global.localStorage.setItem(PENDING_STUDIO_KEY, raw);
        } catch (e) {}
        switchTab('studio');
    }

    function consumeStudioHandoff() {
        let parsed = null;
        if (memoryPendingStudio) {
            parsed = memoryPendingStudio;
        } else {
            try {
                const raw =
                    global.sessionStorage.getItem(PENDING_STUDIO_KEY) ||
                    global.localStorage.getItem(PENDING_STUDIO_KEY);
                if (raw) parsed = JSON.parse(raw);
            } catch (e) {
                parsed = null;
            }
        }
        clearStudioHandoff();
        if (!parsed) return null;
        if (parsed._ts && Date.now() - Number(parsed._ts) > 60000) return null;
        return parsed;
    }

    function handoffToEditor(payload) {
        const record = Object.assign({ _ts: Date.now() }, payload || {});
        memoryPendingEditor = record;
        const raw = JSON.stringify(record);
        try {
            global.sessionStorage.setItem(PENDING_EDITOR_KEY, raw);
        } catch (e) {}
        try {
            global.localStorage.setItem(PENDING_EDITOR_KEY, raw);
        } catch (e) {}
        switchTab('video-editor');
    }

    function consumeEditorHandoff() {
        let parsed = null;
        if (memoryPendingEditor) {
            parsed = memoryPendingEditor;
        } else {
            try {
                const raw =
                    global.sessionStorage.getItem(PENDING_EDITOR_KEY) ||
                    global.localStorage.getItem(PENDING_EDITOR_KEY);
                if (raw) parsed = JSON.parse(raw);
            } catch (e) {
                parsed = null;
            }
        }
        memoryPendingEditor = null;
        try {
            global.sessionStorage.removeItem(PENDING_EDITOR_KEY);
        } catch (e) {}
        try {
            global.localStorage.removeItem(PENDING_EDITOR_KEY);
        } catch (e) {}
        if (!parsed) return null;
        if (parsed._ts && Date.now() - Number(parsed._ts) > 60000) return null;
        return parsed;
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
                clearStudioHandoff();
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

        // Capture pristine initial page markup BEFORE App.shell & modules mutate the DOM
        const initialMain = document.getElementById('page-main');
        const curFile = PAGE_URLS[pageKey];
        if (supportsSoftNavigation() && curFile && initialMain && !pageCache.has(curFile)) {
            pageCache.set(curFile, {
                title: document.title,
                mainHtml: initialMain.innerHTML,
                pageKey,
                localScripts: Array.from(loadedScriptSrcs).filter((s) => !/^https?:\/\//i.test(s))
            });
        }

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

            // Delegated Back button support across any soft-swapped page
            document.addEventListener('click', (e) => {
                const backBtn = e.target.closest('[data-back-tab]');
                if (backBtn) {
                    const target = backBtn.getAttribute('data-back-tab');
                    if (target && PAGE_URLS[target]) switchTab(target);
                    else switchBack();
                    return;
                }

                if (!supportsSoftNavigation()) return;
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

            if (supportsSoftNavigation()) {
                // Prefetch on hover/touchstart for instant response
                document.addEventListener('pointerover', (e) => {
                    const link = e.target.closest('a[data-page-link]');
                    if (link) prefetchPage(link.getAttribute('href'));
                }, { passive: true });

                // Warm cache silently in background after first paint (skip on Data Saver)
                const scheduleWarmup = global.requestIdleCallback || ((fn) => setTimeout(fn, 650));
                scheduleWarmup(() => {
                    if (global.navigator?.connection?.saveData) return;
                    ['index.html', 'studio.html', 'video-editor.html', 'library.html', 'tools.html', 'planner.html', 'trends.html', 'series.html'].forEach((u) => {
                        prefetchPage(u);
                    });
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

    App.router = { switchTab, switchBack, handoffToStudio, consumeStudioHandoff, clearStudioHandoff, handoffToEditor, consumeEditorHandoff, prefetchPage, PAGE_URLS };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(window);

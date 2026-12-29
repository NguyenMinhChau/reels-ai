/* ==========================================================================
   Centralized Reactive-Lite State Store (Targeted Subscriptions, No Extra Re-renders)
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { STORAGE_KEYS, MAX_TEMPLATES } = App.CONFIG;
    const { safeStorage } = App.utils;

    function loadInitialTemplates() {
        const saved = safeStorage.get(STORAGE_KEYS.TEMPLATES, null);
        if (!Array.isArray(saved)) return [];
        return saved.filter((t) => t && t.title && t.hook).slice(0, MAX_TEMPLATES || 120);
    }

    function loadInitialScripts() {
        const saved = safeStorage.get(STORAGE_KEYS.SCRIPTS, null);
        return Array.isArray(saved) ? saved : [];
    }

    function loadInitialGoals() {
        const saved = safeStorage.get(STORAGE_KEYS.GOALS, null);
        if (saved && typeof saved === 'object') {
            return {
                views: Math.max(0, Number(saved.views) || 0),
                follows: Math.max(0, Number(saved.follows) || 0)
            };
        }
        return { views: 0, follows: 0 };
    }

    function loadInitialRecentProjects() {
        const saved = safeStorage.get(STORAGE_KEYS.RECENT_PROJECTS, null);
        return Array.isArray(saved) ? saved.slice(0, 20) : [];
    }

    const state = {
        templates: loadInitialTemplates(),
        userScripts: loadInitialScripts(),
        userGoals: loadInitialGoals(),
        recentProjects: loadInitialRecentProjects(),
        activeTab: 'studio',
        currentCategory: 'all',
        searchQuery: '',
        onlyNewTemplates: false,
        mobilePlannerStatus: 'idea',
        apiKey: safeStorage.getRaw(STORAGE_KEYS.API_KEY, '').trim(),
        openaiKey: safeStorage.getRaw(STORAGE_KEYS.OPENAI_KEY, '').trim(),
        aiProvider: safeStorage.getRaw(STORAGE_KEYS.AI_PROVIDER, 'auto').trim() || 'auto',
        voiceboxUrl: App.utils.sanitizeHttpUrl(
            safeStorage.getRaw(STORAGE_KEYS.VOICEBOX_URL, App.CONFIG.VOICEBOX_DEFAULT_URL || 'http://127.0.0.1:17493'),
            App.CONFIG.VOICEBOX_DEFAULT_URL || 'http://127.0.0.1:17493'
        ),
        proxyUrl: App.utils.sanitizeHttpUrl(safeStorage.getRaw(STORAGE_KEYS.PROXY_URL, ''), ''),
        studioBridgeUrl: App.utils.sanitizeHttpUrl(safeStorage.getRaw(STORAGE_KEYS.STUDIO_BRIDGE_URL, ''), ''),
        studioBridgeToken: safeStorage.getRaw(STORAGE_KEYS.STUDIO_BRIDGE_TOKEN, '').trim(),
        textModel: safeStorage.getRaw(STORAGE_KEYS.TEXT_MODEL, 'auto').trim() || 'auto',
        theme: safeStorage.getRaw(STORAGE_KEYS.THEME, 'light'),
        autoDumpOnBoot: safeStorage.get(STORAGE_KEYS.AUTO_DUMP_ON_BOOT, false) === true
    };

    const subscribers = {
        templates: new Set(),
        scripts: new Set(),
        goals: new Set(),
        projects: new Set(),
        tab: new Set(),
        apiKey: new Set(),
        theme: new Set()
    };

    function notify(channel) {
        const listeners = subscribers[channel];
        if (!listeners) return;
        listeners.forEach((fn) => {
            try {
                fn(state);
            } catch (e) {
                console.error(`Store listener error [${channel}]:`, e);
            }
        });
    }

    const store = {
        getState() {
            return state;
        },

        subscribe(channel, fn) {
            if (!subscribers[channel]) return () => {};
            subscribers[channel].add(fn);
            return () => subscribers[channel].delete(fn);
        },

        setActiveTab(tabName) {
            if (state.activeTab === tabName) return;
            state.activeTab = tabName;
            notify('tab');
        },

        setCategory(cat) {
            if (state.currentCategory === cat) return;
            state.currentCategory = cat;
            notify('templates');
        },

        setSearchQuery(q) {
            const next = String(q || '').trim().toLowerCase();
            if (state.searchQuery === next) return;
            state.searchQuery = next;
            notify('templates');
        },

        setOnlyNewTemplates(flag) {
            const next = Boolean(flag);
            if (state.onlyNewTemplates === next) return;
            state.onlyNewTemplates = next;
            notify('templates');
        },

        setMobilePlannerStatus(status) {
            if (state.mobilePlannerStatus === status) return;
            state.mobilePlannerStatus = status;
            notify('scripts');
        },

        prependTemplates(newItems) {
            if (!Array.isArray(newItems) || newItems.length === 0) return 0;
            const existingTitles = new Set(state.templates.map((t) => t.title.trim().toLowerCase()));
            const validCategories = ['office', 'career', 'finance', 'humor', 'lifehack', 'warning', 'reminder', 'music', 'vlog', 'bts'];
            const toAdd = [];

            newItems.forEach((item, idx) => {
                const title = (item.title || '').trim();
                const hook = (item.hook || '').trim();
                if (!title || !hook || existingTitles.has(title.toLowerCase())) return;
                existingTitles.add(title.toLowerCase());

                const safeCat = validCategories.includes(item.category)
                    ? item.category
                    : state.currentCategory !== 'all'
                        ? state.currentCategory
                        : 'lifehack';

                toAdd.push({
                    id: `tpl-ai-${Date.now()}-${idx}`,
                    category: safeCat,
                    title,
                    duration: item.duration || '25s',
                    viralScore: item.viralScore || '96%',
                    hook,
                    body: (item.body || '').trim(),
                    cta: (item.cta || '').trim(),
                    hashtags: (item.hashtags || '').trim(),
                    isNew: true
                });
            });

            if (toAdd.length === 0) return 0;
            state.templates = [...toAdd, ...state.templates].slice(0, MAX_TEMPLATES || 120);
            safeStorage.set(STORAGE_KEYS.TEMPLATES, state.templates);
            notify('templates');
            return toAdd.length;
        },

        removeTemplate(id) {
            const prevLen = state.templates.length;
            state.templates = state.templates.filter((t) => t.id !== id);
            if (state.templates.length === prevLen) return false;
            safeStorage.set(STORAGE_KEYS.TEMPLATES, state.templates);
            notify('templates');
            return true;
        },

        clearTemplates() {
            state.templates = [];
            state.currentCategory = 'all';
            state.searchQuery = '';
            state.onlyNewTemplates = false;
            safeStorage.set(STORAGE_KEYS.TEMPLATES, []);
            notify('templates');
        },

        upsertUserScript(data) {
            const idx = state.userScripts.findIndex((s) => s.id === data.id);
            const isUpdate = idx !== -1;
            if (isUpdate) {
                state.userScripts[idx] = data;
            } else {
                state.userScripts.unshift(data);
            }
            safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
            notify('scripts');
            return isUpdate;
        },

        batchUpsertUserScripts(list = []) {
            if (!Array.isArray(list) || list.length === 0) return 0;
            let count = 0;
            list.forEach((data) => {
                if (!data || !data.id) return;
                const idx = state.userScripts.findIndex((s) => s.id === data.id);
                if (idx !== -1) {
                    state.userScripts[idx] = data;
                } else {
                    state.userScripts.unshift(data);
                }
                count++;
            });
            if (count > 0) {
                safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
                notify('scripts');
            }
            return count;
        },

        addUserScriptsBatch(items) {
            if (!Array.isArray(items) || items.length === 0) return 0;
            const existingIds = new Set(state.userScripts.map((s) => s.id));
            const clean = items.filter((item) => item && item.id && !existingIds.has(item.id));
            if (clean.length === 0) return 0;
            state.userScripts = [...clean, ...state.userScripts];
            safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
            notify('scripts');
            return clean.length;
        },

        moveScriptStatus(id, newStatus) {
            const item = state.userScripts.find((s) => s.id === id);
            if (!item || item.status === newStatus) return false;
            item.status = newStatus;
            safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
            notify('scripts');
            return true;
        },

        deleteUserScript(id) {
            const idx = state.userScripts.findIndex((s) => s.id === id);
            if (idx === -1) return null;
            const [removed] = state.userScripts.splice(idx, 1);
            safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
            notify('scripts');
            return { item: removed, index: idx };
        },

        restoreUserScript(item, index = 0) {
            if (!item) return;
            if (state.userScripts.some((s) => s.id === item.id)) return;
            const safeIdx = Math.max(0, Math.min(index, state.userScripts.length));
            state.userScripts.splice(safeIdx, 0, item);
            safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
            notify('scripts');
        },

        updateGoals(views, follows) {
            const nextViews = Math.max(0, parseInt(views, 10) || 0);
            const nextFollows = Math.max(0, parseInt(follows, 10) || 0);
            if (state.userGoals.views === nextViews && state.userGoals.follows === nextFollows) return;
            state.userGoals = { views: nextViews, follows: nextFollows };
            safeStorage.set(STORAGE_KEYS.GOALS, state.userGoals);
            notify('goals');
        },

        updateScriptMetrics(id, metrics = {}) {
            const item = state.userScripts.find((s) => s.id === id);
            if (!item) return false;
            item.metrics = {
                views: Math.max(0, Number(metrics.views) || 0),
                watchTimeSec: Math.max(0, Number(metrics.watchTimeSec) || 0),
                completionRate: Math.max(0, Math.min(100, Number(metrics.completionRate) || 0)),
                followsGained: Math.max(0, Number(metrics.followsGained) || 0),
                updatedAt: new Date().toISOString()
            };
            safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
            notify('scripts');
            return true;
        },

        setApiKey(key) {
            const clean = String(key || '').trim();
            state.apiKey = clean;
            safeStorage.setRaw(STORAGE_KEYS.API_KEY, clean);
            notify('apiKey');
        },

        setOpenaiKey(key) {
            const clean = String(key || '').trim();
            state.openaiKey = clean;
            safeStorage.setRaw(STORAGE_KEYS.OPENAI_KEY, clean);
            notify('apiKey');
        },

        setAiProvider(provider) {
            const clean = ['auto', 'gemini', 'openai'].includes(provider) ? provider : 'auto';
            state.aiProvider = clean;
            safeStorage.setRaw(STORAGE_KEYS.AI_PROVIDER, clean);
            notify('apiKey');
        },

        setVoiceboxUrl(url) {
            const fallback = App.CONFIG.VOICEBOX_DEFAULT_URL || 'http://127.0.0.1:17493';
            const clean = App.utils.sanitizeHttpUrl(url, fallback);
            state.voiceboxUrl = clean;
            safeStorage.setRaw(STORAGE_KEYS.VOICEBOX_URL, state.voiceboxUrl);
            notify('apiKey');
        },

        setProxyUrl(url) {
            const clean = App.utils.sanitizeHttpUrl(url, '');
            state.proxyUrl = clean;
            safeStorage.setRaw(STORAGE_KEYS.PROXY_URL, clean);
            notify('apiKey');
        },

        setStudioBridgeUrl(url) {
            const clean = App.utils.sanitizeHttpUrl(url, '');
            state.studioBridgeUrl = clean;
            if (STORAGE_KEYS.STUDIO_BRIDGE_URL) safeStorage.setRaw(STORAGE_KEYS.STUDIO_BRIDGE_URL, clean);
            notify('apiKey');
        },

        setStudioBridgeToken(token) {
            const clean = String(token || '').trim();
            state.studioBridgeToken = clean;
            if (STORAGE_KEYS.STUDIO_BRIDGE_TOKEN) safeStorage.setRaw(STORAGE_KEYS.STUDIO_BRIDGE_TOKEN, clean);
            notify('apiKey');
        },

        getStudioBridgeHeaders(extra = {}) {
            const headers = { ...extra };
            if (state.studioBridgeToken) {
                headers['x-studio-token'] = state.studioBridgeToken;
            }
            return headers;
        },

        setTextModel(model) {
            const clean = String(model || 'auto').trim() || 'auto';
            state.textModel = clean;
            safeStorage.setRaw(STORAGE_KEYS.TEXT_MODEL, clean);
        },

        setTheme(theme) {
            const next = theme === 'dark' ? 'dark' : 'light';
            state.theme = next;
            safeStorage.setRaw(STORAGE_KEYS.THEME, next);
            notify('theme');
        },

        setAutoDumpOnBoot(enabled) {
            const next = Boolean(enabled);
            state.autoDumpOnBoot = next;
            safeStorage.set(STORAGE_KEYS.AUTO_DUMP_ON_BOOT, next);
        },

        saveRecentProject(project) {
            if (!project || !project.title) return null;
            const cleanTitle = String(project.title).trim();
            const projId = project.id || `proj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            const entry = {
                id: projId,
                title: cleanTitle,
                format: project.format || 'reels',
                aspectRatio: project.aspectRatio || '9:16',
                scenes: Array.isArray(project.scenes) ? project.scenes.filter(Boolean).slice(0, 40) : [],
                visualPrompts: Array.isArray(project.visualPrompts) ? project.visualPrompts.slice(0, 40) : [],
                keyframePrompts: Array.isArray(project.keyframePrompts) ? project.keyframePrompts.slice(0, 40) : [],
                visualStyle: project.visualStyle || 'ai-layered-2d',
                voice: project.voice || 'Aoede',
                bgm: project.bgm || 'upbeat',
                hashtags: project.hashtags || '',
                duration: Number(project.duration) || 0,
                updatedAt: new Date().toISOString()
            };
            const filtered = state.recentProjects.filter(
                (p) => p.id !== projId && p.title.toLowerCase() !== cleanTitle.toLowerCase()
            );
            state.recentProjects = [entry, ...filtered].slice(0, 20);
            safeStorage.set(STORAGE_KEYS.RECENT_PROJECTS, state.recentProjects);
            notify('projects');
            return entry;
        },

        addRecentProject(project) {
            return this.saveRecentProject(project);
        },

        removeRecentProject(id) {
            const before = state.recentProjects.length;
            state.recentProjects = state.recentProjects.filter((p) => p.id !== id);
            if (state.recentProjects.length !== before) {
                safeStorage.set(STORAGE_KEYS.RECENT_PROJECTS, state.recentProjects);
                notify('projects');
                return true;
            }
            return false;
        },

        exportBackup() {
            return {
                version: 2,
                exportedAt: new Date().toISOString(),
                templates: state.templates,
                userScripts: state.userScripts,
                userGoals: state.userGoals
            };
        },

        importBackup(payload) {
            if (!payload || typeof payload !== 'object') throw new Error('File sao lưu không hợp lệ');
            if (Array.isArray(payload.templates) && payload.templates.length > 0) {
                state.templates = payload.templates
                    .filter((t) => t && typeof t.title === 'string' && typeof t.hook === 'string')
                    .slice(0, MAX_TEMPLATES || 120);
                safeStorage.set(STORAGE_KEYS.TEMPLATES, state.templates);
                notify('templates');
            }
            if (Array.isArray(payload.userScripts)) {
                state.userScripts = payload.userScripts
                    .filter((s) => s && typeof s.id === 'string' && typeof s.title === 'string')
                    .map((s) => ({
                        ...s,
                        episodeNumber: s.episodeNumber ? Math.max(1, parseInt(s.episodeNumber, 10) || 1) : undefined,
                        totalEpisodes: s.totalEpisodes ? Math.max(1, parseInt(s.totalEpisodes, 10) || 1) : undefined
                    }));
                safeStorage.set(STORAGE_KEYS.SCRIPTS, state.userScripts);
                notify('scripts');
            }
            if (payload.userGoals && typeof payload.userGoals === 'object') {
                this.updateGoals(payload.userGoals.views, payload.userGoals.follows);
            }
        }
    };

    App.store = store;
})(window);

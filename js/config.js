/* ==========================================================================
   Configuration & Constants
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});

    App.CONFIG = {
        STORAGE_KEYS: {
            TEMPLATES: 'reels_studio_templates_ai_v1',
            LEGACY_TEMPLATES_V2: 'reels_studio_templates_v5',
            ROTATION_HISTORY: 'reels_studio_rotation_history',
            SCRIPTS: 'reels_studio_scripts_ai_v1',
            GOALS: 'reels_studio_goals',
            API_KEY: 'reels_studio_gemini_api_key',
            TEXT_MODEL: 'reels_studio_text_model',
            THEME: 'reels_studio_theme',
            AUTO_DUMP_ON_BOOT: 'reels_studio_auto_dump_boot',
            RECENT_PROJECTS: 'reels_studio_recent_projects_v1'
        },
        MAX_TEMPLATES: 120,

        GOAL_TARGETS: {
            VIEWS: 1000000,
            FOLLOWS: 5000
        },

        GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/models',
        GEMINI_LIVE_WS_URL: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
        MODELS: {
            TEXT: 'gemini-4-hydrogen',
            TEXT_FALLBACKS: [
                'gemini-3.5-flash-lite',
                'gemini-3.1-flash-lite',
                'gemini-4-argon',
                'gemini-4-neon',
                'gemma-4-31b-it',
                'gemma-4-26b-a4b-it'
            ],
            TTS: 'gemini-3.8-flash-lite-tts',
            TTS_PRO: 'gemini-3.8-flash-tts',
            LIVE_38: 'gemini-3.8-live',
            LIVE_3_FLASH: 'gemini-3-flash-live',
            IMAGE_PRIMARY: 'gemini-nano-banana-2.1',
            IMAGE_FALLBACK: 'gemini-3.1-flash-lite-image'
        },

        API_POLICY: {
            MAX_CONCURRENT_REQUESTS: 2,
            REQUEST_GAP_MS: 350,
            REQUEST_TIMEOUT_MS: 22000,
            RETRYABLE_STATUSES: [429, 500, 502, 503, 504],
            MAX_RETRIES: 1,
            DUMP_COOLDOWN_MS: 3000,
            REWRITE_COOLDOWN_MS: 2000,
            MAX_CACHE_ENTRIES: 120
        },

        CATEGORY_BADGES: {
            office: {
                label: '🏢 Công sở & Drama',
                cls: 'bg-[#eef4ff] text-[#105aff] border-[#c0d4ff] dark:bg-[#18233d] dark:text-[#709bff] dark:border-[#2c3a66]'
            },
            career: {
                label: '💼 IT / MKT / Sale',
                cls: 'bg-[#eef4ff] text-[#1e31a8] border-[#c0d4ff] dark:bg-[#18233d] dark:text-[#709bff] dark:border-[#2c3a66]'
            },
            finance: {
                label: '💰 Tài chính',
                cls: 'bg-[#dcfce7]/65 text-[#16a34a] border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
            },
            humor: {
                label: '😂 Hài hước',
                cls: 'bg-[#fff0e8] text-[#ff5900] border-[#ffe2cc] dark:bg-[#2a1c12] dark:text-[#ff7a33] dark:border-[#ff5900]/30'
            },
            lifehack: {
                label: '💡 Mẹo vặt',
                cls: 'bg-[#dcfce7]/65 text-[#16a34a] border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
            },
            warning: {
                label: '⚠️ Cảnh báo',
                cls: 'bg-[#fee2e2]/70 text-[#dc2626] border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
            },
            reminder: {
                label: '🔔 Nhắc nhở',
                cls: 'bg-[#eef4ff] text-[#105aff] border-[#c0d4ff] dark:bg-[#18233d] dark:text-[#709bff] dark:border-[#2c3a66]'
            },
            music: {
                label: '🎵 Nhạc & Mood',
                cls: 'bg-[#fff0e8] text-[#ff5900] border-[#ffe2cc] dark:bg-[#2a1c12] dark:text-[#ff7a33] dark:border-[#ff5900]/30'
            },
            vlog: {
                label: '☕ Mini Vlog',
                cls: 'bg-[#f7f9fc] text-[#1f2c33] border-[#e6e9ed] dark:bg-[#1d2630] dark:text-white/80 dark:border-white/15'
            },
            bts: {
                label: '🎬 Sự thật',
                cls: 'bg-[#f7f9fc] text-[#1f2c33] border-[#e6e9ed] dark:bg-[#1d2630] dark:text-white/80 dark:border-white/15'
            }
        },

        SCENE_META: [
            { badge: '1. Hook', cls: 'text-[#ff5900] bg-[#fff0e8] dark:text-[#ff7a33] dark:bg-[#2a1c12]', placeholder: 'Câu mở đầu 3 giây đầu gây tò mò...' },
            { badge: '2. Bối cảnh', cls: 'text-[#105aff] bg-[#eef4ff] dark:text-[#709bff] dark:bg-[#18233d]', placeholder: 'Thực trạng đời thường ai cũng gặp...' },
            { badge: '3. Bước 1', cls: 'text-[#105aff] bg-[#eef4ff] dark:text-[#709bff] dark:bg-[#18233d]', placeholder: 'Diễn biến / Cách làm chi tiết 1...' },
            { badge: '4. Bước 2', cls: 'text-[#105aff] bg-[#eef4ff] dark:text-[#709bff] dark:bg-[#18233d]', placeholder: 'Bí quyết đắt giá / Diễn biến 2...' },
            { badge: '5. Kết/CTA', cls: 'text-[#16a34a] bg-[#dcfce7] dark:text-emerald-300 dark:bg-emerald-500/20', placeholder: 'Thành quả & Kêu gọi Follow...' }
        ],

        MOTION_TYPES: ['zoomIn', 'panRight', 'zoomOut', 'panLeft', 'zoomIn', 'panRight']
    };
})(window);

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
            OPENAI_KEY: 'reels_studio_openai_api_key_v1',
            AI_PROVIDER: 'reels_studio_ai_provider_v1',
            VOICEBOX_URL: 'reels_studio_voicebox_url_v1',
            STUDIO_BRIDGE_URL: 'reels_studio_bridge_url_v1',
            STUDIO_BRIDGE_TOKEN: 'reels_studio_bridge_token_v1',
            TEXT_MODEL: 'reels_studio_text_model',
            PROXY_URL: 'reels_studio_proxy_url_v1',
            THEME: 'reels_studio_theme',
            AUTO_DUMP_ON_BOOT: 'reels_studio_auto_dump_boot',
            RECENT_PROJECTS: 'reels_studio_recent_projects_v1',
            EXPORT_QUALITY: 'reels_studio_export_quality_v1',
            SUBTITLE_STYLE: 'reels_studio_subtitle_style_v1'
        },
        MAX_TEMPLATES: 120,

        GOAL_TARGETS: {
            VIEWS: 1000000,
            FOLLOWS: 5000
        },

        GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/models',
        GEMINI_INTERACTIONS_URL: 'https://generativelanguage.googleapis.com/v1beta/interactions',
        GEMINI_LIVE_WS_URL: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
        OPENAI_CHAT_URL: 'https://api.openai.com/v1/chat/completions',
        VOICEBOX_DEFAULT_URL: 'http://127.0.0.1:17493',
        OPENAI_MODELS: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1'],
        MODELS: {
            TEXT: 'gemini-3.5-flash-lite',
            TEXT_PRO: 'gemini-4-hydrogen',
            TEXT_FALLBACKS: [
                'gemini-4-hydrogen',
                'gemini-3.1-flash-lite',
                'gemma-4-31b-it',
                'gemma-4-26b-a4b-it'
            ],
            TTS: 'gemini-3.8-flash-lite-tts',
            TTS_PRO: 'gemini-3.8-flash-tts',
            LIVE_4: 'gemini-4-live',
            IMAGE_PRIMARY: 'gemini-nano-banana-2.1',
            IMAGE_FALLBACK: 'gemini-3.1-flash-lite-image',
            IMAGE_PRO: 'gemini-nano-banana-3',
            VIDEO_OMNI: 'gemini-omni-1.2-flash',
            MUSIC_CLIP: 'lyria-3-clip-preview',
            MUSIC_FULL: 'lyria-4'
        },

        LIFE_TOPIC_DOMAINS: [
            { id: 'any', label: '🎲 Chủ đề bất kỳ (VN & Kiều bào)', pillar: 'Đời sống', defaultTone: 'viral', niche: 'all', rssQuery: 'tin nóng đời sống xu hướng việt nam cộng đồng người việt nước ngoài hôm nay' },
            { id: 'overseas', label: '🌏 Người Việt Nước Ngoài', pillar: 'Đời sống', defaultTone: 'healing', niche: 'overseas', rssQuery: 'người việt ở nước ngoài kiều bào du học sinh mỹ nhật hàn úc châu âu mới nhất' },
            { id: 'life', label: '🏠 Đời sống & Gia đình', pillar: 'Đời sống', defaultTone: 'comedy-45s', niche: 'life', rssQuery: 'đời sống gia đình mẹo vặt xã hội người việt trong và ngoài nước mới nhất' },
            { id: 'finance', label: '💰 Tài chính & Tiêu dùng', pillar: 'Tài chính', defaultTone: 'drama', niche: 'finance', rssQuery: 'tài chính cá nhân tiêu dùng tỷ giá kiều hối cảnh báo lừa đảo việt nam mới nhất' },
            { id: 'health', label: '🥗 Sức khỏe & Dinh dưỡng', pillar: 'Sức khỏe', defaultTone: 'healing', niche: 'health', rssQuery: 'sức khỏe dinh dưỡng y tế đời sống người việt mới nhất' },
            { id: 'tech', label: '🤖 Công nghệ & AI', pillar: 'Công nghệ', defaultTone: 'viral', niche: 'tech', rssQuery: 'công nghệ AI bảo mật mạng ứng dụng người việt mới nhất' },
            { id: 'mind', label: '🧠 Tâm lý & Kỹ năng', pillar: 'Tâm lý', defaultTone: 'healing', niche: 'mind', rssQuery: 'tâm lý kỹ năng sống người trẻ việt nam xa quê áp lực mới nhất' },
            { id: 'comedy', label: '😂 Hài hước & Tình huống', pillar: 'Hài hước', defaultTone: 'comedy-45s', niche: 'comedy', rssQuery: 'chuyện hài hước cộng đồng mạng việt nam kiều bào hôm nay' },
            { id: 'science', label: '🔬 Khoa học & Khám phá', pillar: 'Giả định thú vị', defaultTone: 'viral', niche: 'science', rssQuery: 'khoa học khám phá công nghệ vũ trụ lịch sử thú vị mới nhất' },
            { id: 'office', label: '🏢 Công sở & Sự nghiệp', pillar: 'Công sở', defaultTone: 'funny', niche: 'office', rssQuery: 'công sở việc làm lương thưởng người việt trong nước và nước ngoài mới nhất' }
        ],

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
            { badge: '1. Hook (0-3s)', cls: 'text-[#c2410c] bg-[#ffedd5] dark:text-[#fdba74] dark:bg-[#3a2012]', placeholder: 'Câu mở đầu 3 giây đầu gây tò mò...' },
            { badge: '2. Tình huống', cls: 'text-[#1c1917] bg-[#fef3c7] dark:text-[#fde047] dark:bg-[#3a2f14]', placeholder: 'Thực trạng đời thường ai cũng gặp...' },
            { badge: '3. Cao trào', cls: 'text-[#1c1917] bg-[#fef3c7] dark:text-[#fde047] dark:bg-[#3a2f14]', placeholder: 'Đẩy tình huống lên cao trào / cú ngoặt...' },
            { badge: '4. Punchline', cls: 'text-[#c2410c] bg-[#ffedd5] dark:text-[#fdba74] dark:bg-[#3a2012]', placeholder: 'Câu chốt hài hước / thâm thúy...' },
            { badge: '5. Kết/CTA', cls: 'text-[#15803d] bg-[#dcfce7] dark:text-[#86efac] dark:bg-[#143320]', placeholder: 'Câu hỏi kết & Kêu gọi Follow...' }
        ],

        MOTION_TYPES: ['zoomIn', 'panRight', 'zoomOut', 'panLeft', 'zoomIn', 'panRight'],

        CONTENT_FORMATS: {
            reels: {
                id: 'reels',
                label: 'Reels / Shorts',
                shortDesc: 'TikTok • FB Reels • YT Shorts',
                kind: 'video',
                defaultRatio: '9:16',
                allowedRatios: ['9:16', '4:5', '1:1'],
                minSec: 15,
                maxSec: 60,
                recommendedSec: 45,
                defaultScenes: 5,
                wordsPerSec: 2.6,
                badge: '9:16 • 15-60s'
            },
            story: {
                id: 'story',
                label: 'Story Ngắn',
                shortDesc: 'FB Story • IG Story • Zalo',
                kind: 'video',
                defaultRatio: '9:16',
                allowedRatios: ['9:16'],
                minSec: 5,
                maxSec: 15,
                recommendedSec: 15,
                defaultScenes: 3,
                wordsPerSec: 2.8,
                badge: '9:16 • Tối đa 15s'
            },
            'long-video': {
                id: 'long-video',
                label: 'Video Dài',
                shortDesc: 'YouTube • Facebook Watch',
                kind: 'video',
                defaultRatio: '16:9',
                allowedRatios: ['16:9', '1:1', '9:16'],
                minSec: 60,
                maxSec: 600,
                recommendedSec: 180,
                defaultScenes: 12,
                wordsPerSec: 2.5,
                badge: '16:9 • 1–10 phút'
            },
            'post-image': {
                id: 'post-image',
                label: 'Post Image',
                shortDesc: 'Ảnh Card Meme / Infographic',
                kind: 'image',
                defaultRatio: '4:5',
                allowedRatios: ['4:5', '1:1', '16:9', '9:16'],
                minSec: 0,
                maxSec: 0,
                recommendedSec: 0,
                defaultScenes: 1,
                wordsPerSec: 0,
                badge: '4:5 / 1:1 • PNG'
            },
            carousel: {
                id: 'carousel',
                label: 'Carousel 5–7 Ảnh',
                shortDesc: 'TikTok Photo Mode • FB/IG Slide',
                kind: 'carousel',
                defaultRatio: '4:5',
                allowedRatios: ['4:5', '1:1', '9:16'],
                minSec: 0,
                maxSec: 0,
                recommendedSec: 0,
                defaultScenes: 6,
                wordsPerSec: 0,
                badge: '4:5 • 6 Slides .ZIP'
            },
            'post-image-text': {
                id: 'post-image-text',
                label: 'Post Image + Text',
                shortDesc: 'Ảnh Card + Bài viết Facebook/IG',
                kind: 'image-text',
                defaultRatio: '4:5',
                allowedRatios: ['4:5', '1:1', '16:9'],
                minSec: 0,
                maxSec: 0,
                recommendedSec: 0,
                defaultScenes: 1,
                wordsPerSec: 0,
                badge: '4:5 + Caption'
            },
            'post-text': {
                id: 'post-text',
                label: 'Post Text',
                shortDesc: 'Status FB • Threads • X',
                kind: 'text',
                defaultRatio: '1:1',
                allowedRatios: ['1:1'],
                minSec: 0,
                maxSec: 0,
                recommendedSec: 0,
                defaultScenes: 0,
                wordsPerSec: 0,
                badge: 'Text Viral'
            }
        }
    };
})(window);

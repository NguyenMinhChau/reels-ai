/* ==========================================================================
   Channel Brand Kit & Multi-Topic Persona Service
   - Supports multiple channel personas covering ALL life topics:
     1. Chuyện Gì Cũng Kể (Cat Mascot Comedy)
     2. Đời Thực & Tài Liệu (Real-life / Documentary / No Mascot Lock)
     3. Mẹo Hay & Tài Chính (Clean Explainer / Infographic)
     4. Tâm Sự & Chữa Lành (Warm Cinematic Storytelling)
     5. Kênh Tự Do (Zero-constraint Creator Mode)
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { safeStorage } = App.utils;

    const STORAGE_KEY = 'reels_studio_brand_kits_v2';
    const LEGACY_STORAGE_KEY = 'reels_studio_brand_kits_v1';

    const DEFAULT_PROFILES = [
        {
            id: 'chuyen-gi-cung-ke',
            channelName: 'Chuyện Gì Cũng Kể',
            tagline: 'Cười một chút, đời dễ thở hơn!',
            subTagline: 'Kể chuyện đời thường... theo cách không bình thường!',
            pillars: ['Đời sống', 'Hài hước', 'Giả định thú vị'],
            preferredVisualStyle: 'ai-layered-2d',
            palette: {
                primary: '#FACC15',
                dark: '#0C1B21',
                cream: '#F5E6D3',
                accent: '#EA580C'
            },
            characterBible:
                'A cute cool orange tabby cat wearing a bright yellow hoodie with a black paw print on the chest and black sunglasses, expressive Pixar-style 3D/2D cinematic animation, warm golden cozy lighting, modern living room or cafe backdrop',
            imagePromptTemplate:
                'A cute cool orange tabby cat wearing a yellow hoodie with paw print and black sunglasses, smiling confidently or reacting expressively, cinematic 3D, warm lighting, modern living room, high detail, no text, no watermark',
            videoPromptTemplate:
                'A funny animated short video of a cool orange tabby cat in yellow hoodie and black sunglasses, showing daily life situations with expressive emotions, cinematic style, 1080p, no text, no watermark',
            voiceMap: {
                narrator: 'Aoede',
                cat: 'Puck',
                male: 'Fenrir',
                female: 'Kore'
            },
            scheduleCadence: {
                videosPerDay: 2,
                daysPerWeek: 6,
                slots: ['11:30', '20:00'],
                restDay: 0
            },
            showWatermark: true,
            enabled: true
        },
        {
            id: 'life-doc-real',
            channelName: 'Góc Nhìn Đời Thực',
            tagline: 'Chuyện thật, góc nhìn sắc, giá trị ngay!',
            subTagline: 'Đời sống, công nghệ, sức khỏe, tài chính & xu hướng mỗi ngày',
            pillars: ['Đời sống', 'Tài chính', 'Sức khỏe', 'Công nghệ'],
            preferredVisualStyle: 'google-flow',
            palette: {
                primary: '#38BDF8',
                dark: '#0F172A',
                cream: '#F8FAFC',
                accent: '#F97316'
            },
            characterBible:
                'Authentic realistic cinematography in everyday modern Vietnam (bustling street, sunlit home kitchen, modern office desk, cozy cafe), natural skin tones, shallow depth of field 35mm lens, realistic motion, no cartoon mascot, no text, no watermark',
            imagePromptTemplate:
                'Photorealistic editorial shot of everyday life in Vietnam, natural daylight, shallow depth of field, authentic human expression and objects, no text, no watermark',
            videoPromptTemplate:
                'Cinematic live-action vertical/horizontal video of authentic daily life situation in Vietnam, smooth camera movement, natural lighting, 1080p, no text',
            voiceMap: {
                narrator: 'Zephyr',
                cat: 'Puck',
                male: 'Charon',
                female: 'Kore'
            },
            scheduleCadence: {
                videosPerDay: 2,
                daysPerWeek: 6,
                slots: ['11:30', '20:00'],
                restDay: 0
            },
            showWatermark: false,
            enabled: true
        },
        {
            id: 'smart-life-tips',
            channelName: 'Mẹo Hay & Kiến Thức',
            tagline: 'Hiểu nhanh trong 45 giây — Áp dụng cả đời!',
            subTagline: 'Tài chính cá nhân, mẹo gia đình, khoa học & kỹ năng sống',
            pillars: ['Tài chính', 'Sức khỏe', 'Khoa học', 'Công sở'],
            preferredVisualStyle: 'motion',
            palette: {
                primary: '#10B981',
                dark: '#064E3B',
                cream: '#ECFDF5',
                accent: '#F59E0B'
            },
            characterBible:
                'Crisp modern flat editorial illustration with clean vector silhouettes, high-contrast emerald and warm amber accents, clear visual metaphors for everyday life tips, finance and health, no text inside artwork',
            imagePromptTemplate:
                'Clean modern editorial illustration showing clear visual metaphor for practical life advice, bold shapes, crisp contrast, no text, no watermark',
            videoPromptTemplate:
                'Smooth clean explainer animation illustrating practical life knowledge with dynamic visual metaphors, crisp colors, no text',
            voiceMap: {
                narrator: 'Kore',
                cat: 'Puck',
                male: 'Fenrir',
                female: 'Aoede'
            },
            scheduleCadence: {
                videosPerDay: 2,
                daysPerWeek: 6,
                slots: ['11:30', '20:00'],
                restDay: 0
            },
            showWatermark: true,
            enabled: true
        },
        {
            id: 'healing-mind',
            channelName: 'Tâm Sự & Chữa Lành',
            tagline: 'Chậm lại một nhịp để thấy lòng nhẹ hơn',
            subTagline: 'Tâm lý học đời thường, bài học trưởng thành & bình yên',
            pillars: ['Tâm lý', 'Đời sống', 'Kỹ năng'],
            preferredVisualStyle: 'ai-cartoon',
            palette: {
                primary: '#FBBF24',
                dark: '#1E1B4B',
                cream: '#FEF3C7',
                accent: '#EC4899'
            },
            characterBible:
                'Warm Studio Ghibli & Makoto Shinkai inspired cozy slice-of-life illustration, soft golden hour window light, rain outside warm cafe, gentle expressive human characters, serene atmosphere, no text',
            imagePromptTemplate:
                'Warm cozy anime slice-of-life illustration, golden hour lighting, calm emotional atmosphere, detailed background, no text',
            videoPromptTemplate:
                'Gentle cinematic animated scene with warm golden light, subtle breeze and calm storytelling mood, 1080p, no text',
            voiceMap: {
                narrator: 'Aoede',
                cat: 'Aoede',
                male: 'Charon',
                female: 'Aoede'
            },
            scheduleCadence: {
                videosPerDay: 1,
                daysPerWeek: 7,
                slots: ['21:00'],
                restDay: -1
            },
            showWatermark: false,
            enabled: true
        },
        {
            id: 'generic-creator',
            channelName: 'Kênh Tự Do (Không ép phong cách)',
            tagline: 'Sáng tạo không giới hạn mọi chủ đề',
            subTagline: 'AI tự chọn bối cảnh & nhân vật phù hợp nhất với từng chủ đề',
            pillars: ['Đời sống', 'Xu hướng', 'Kiến thức', 'Giải trí'],
            preferredVisualStyle: 'ai-layered-2d',
            palette: {
                primary: '#FDE047',
                dark: '#0F172A',
                cream: '#F8FAFC',
                accent: '#EA580C'
            },
            characterBible: '',
            imagePromptTemplate: '',
            videoPromptTemplate: '',
            voiceMap: {
                narrator: 'Aoede',
                cat: 'Puck',
                male: 'Fenrir',
                female: 'Kore'
            },
            scheduleCadence: {
                videosPerDay: 2,
                daysPerWeek: 6,
                slots: ['11:30', '20:00'],
                restDay: 0
            },
            showWatermark: false,
            enabled: false
        }
    ];

    function cloneProfile(p) {
        return {
            ...p,
            pillars: Array.isArray(p.pillars) ? [...p.pillars] : [],
            palette: { ...(p.palette || {}) },
            voiceMap: { ...(p.voiceMap || {}) },
            scheduleCadence: {
                ...(p.scheduleCadence || {}),
                slots: Array.isArray(p.scheduleCadence?.slots) ? [...p.scheduleCadence.slots] : ['11:30', '20:00']
            }
        };
    }

    function loadState() {
        const saved = safeStorage.get(STORAGE_KEY, null);
        if (saved && Array.isArray(saved.profiles) && saved.profiles.length > 0) {
            const existingIds = new Set(saved.profiles.map((p) => p.id));
            const merged = [...saved.profiles];
            DEFAULT_PROFILES.forEach((def) => {
                if (!existingIds.has(def.id)) merged.push(cloneProfile(def));
            });
            return {
                activeId: saved.activeId || merged[0].id,
                profiles: merged
            };
        }

        // Migrate v1 user edits on primary profile if present
        const legacy = safeStorage.get(LEGACY_STORAGE_KEY, null);
        const defaults = DEFAULT_PROFILES.map(cloneProfile);
        if (legacy && Array.isArray(legacy.profiles)) {
            legacy.profiles.forEach((oldP) => {
                const targetIdx = defaults.findIndex((d) => d.id === oldP.id);
                if (targetIdx !== -1) {
                    defaults[targetIdx] = {
                        ...defaults[targetIdx],
                        ...oldP,
                        palette: { ...defaults[targetIdx].palette, ...(oldP.palette || {}) },
                        voiceMap: { ...defaults[targetIdx].voiceMap, ...(oldP.voiceMap || {}) }
                    };
                }
            });
        }
        return {
            activeId: legacy?.activeId || defaults[0].id,
            profiles: defaults
        };
    }

    let brandState = loadState();
    const listeners = new Set();

    function save() {
        safeStorage.set(STORAGE_KEY, brandState);
        listeners.forEach((fn) => {
            try {
                fn(getActiveProfile(), brandState);
            } catch (listenerErr) {
                console.error('BrandKit listener error:', listenerErr);
            }
        });
    }

    function getAllProfiles() {
        return brandState.profiles;
    }

    function getActiveProfile() {
        return brandState.profiles.find((p) => p.id === brandState.activeId) || brandState.profiles[0] || DEFAULT_PROFILES[0];
    }

    function setActiveProfile(id) {
        if (!brandState.profiles.some((p) => p.id === id)) return false;
        brandState.activeId = id;
        save();
        return true;
    }

    function updateActiveProfile(patch = {}) {
        const idx = brandState.profiles.findIndex((p) => p.id === brandState.activeId);
        if (idx === -1) return null;
        const cur = brandState.profiles[idx];
        const next = {
            ...cur,
            ...patch,
            palette: { ...(cur.palette || {}), ...(patch.palette || {}) },
            voiceMap: { ...(cur.voiceMap || {}), ...(patch.voiceMap || {}) },
            scheduleCadence: { ...(cur.scheduleCadence || {}), ...(patch.scheduleCadence || {}) }
        };
        brandState.profiles[idx] = next;
        save();
        return next;
    }

    function subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
    }

    function getCharacterBible(overrideBible = '') {
        if (overrideBible !== undefined && overrideBible !== null) {
            const manual = String(overrideBible).trim();
            if (manual) return manual;
        }
        const prof = getActiveProfile();
        if (!prof?.enabled || prof?.id === 'generic-creator') return '';
        return String(prof?.characterBible || '').trim();
    }

    function buildScriptDirective(storyArc = 'standard') {
        const prof = getActiveProfile();
        const isCatChannel = prof?.id === 'chuyen-gi-cung-ke' && /mèo|cat/i.test(`${prof.characterBible} ${prof.channelName}`);
        const brandBlock =
            prof && prof.id !== 'generic-creator'
                ? `\nĐỊNH HƯỚNG KÊNH "${prof.channelName}":
- Tinh thần / Slogan: "${prof.tagline}"${prof.subTagline ? ` (${prof.subTagline})` : ''}.
- Trụ cột chủ đề: ${(prof.pillars || []).join(', ')}.
- Phong cách dẫn chuyện: ${
                      isCatChannel
                          ? 'Nhân vật dẫn chuyện / Mascot Mèo kể chuyện cá tính mặc hoodie vàng kính đen, hóm hỉnh đời thường (có thể gắn tag [Dẫn]:, [Mèo]:, [Nam]:, [Nữ]: nếu là hội thoại).'
                          : 'Kể chuyện tự nhiên như creator thực thụ, gần gũi đời thực; có thể dùng tag [Dẫn]:, [Nam]:, [Nữ]: khi có đối thoại nhiều người để AI lồng giọng phân vai.'
                  }`
                : '\nĐỊNH HƯỚNG SÁNG TẠO TỰ DO: Tự chọn góc nhìn, nhân vật và bối cảnh sát thực tế nhất với chủ đề người dùng nhập (có thể gắn tag [Dẫn]:, [Nam]:, [Nữ]: khi cần đối thoại).';

        const arcBlock =
            storyArc === 'comedy-45s'
                ? `\nCẤU TRÚC KỊCH BẢN CHUẨN 45 GIÂY (5 NHỊP GIỮ CHÂN TRIỆU VIEW):
- 0–3s (Cảnh 1 - Hook): Câu mở đầu đánh thẳng tâm lý / giả định thú vị khiến người xem khựng lại.
- 3–15s (Cảnh 2–3 - Tình huống): Bối cảnh đời thường ai cũng gặp, dẫn nhập mượt mà.
- 15–30s (Cảnh 4–5 - Cao trào): Đẩy tình huống lên mức bất ngờ / sâu sắc / trớ trêu.
- 30–42s (Cảnh 6–7 - Punchline/Giá trị): Cú chốt đắt giá hoặc bí quyết thực tế.
- 42–45s (Cảnh cuối - Kết & CTA): Câu hỏi mở kích thích comment + lưu/follow.`
                : '';

        return `${brandBlock}${arcBlock}`.trim();
    }

    App.brandKit = {
        DEFAULT_PROFILES,
        getAllProfiles,
        getActiveProfile,
        setActiveProfile,
        updateActiveProfile,
        subscribe,
        getCharacterBible,
        buildScriptDirective
    };
})(window);

import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import type {
  ActiveSeriesContext,
  AspectRatio,
  BgmStyle,
  BrandPreset,
  CameraPreset,
  CarouselSlide,
  ContentFormat,
  ExportQuality,
  PlannerItem,
  SceneItem,
  SeriesEpisode,
  SeriesPlan,
  ServerCapabilities,
  SubtitleStyle,
  ToastItem,
  ToneStyle,
  TtsEngine,
  VisualStyle,
  VoiceEmotion,
  WhisprDictionaryEntry,
  WorkspaceTab
} from '@/types/studio';
import { FORMAT_META, getEffectiveSceneDuration } from '@/lib/utils';

export const DEFAULT_BRAND_PRESETS: BrandPreset[] = [
  {
    id: 'chuyen-gi-cung-ke',
    name: 'Chuyện Gì Cũng Kể',
    tagline: 'Cười một chút, đời dễ thở hơn!',
    accentColor: '#facc15',
    characterBible:
      'Cute expressive orange tabby cat in bright yellow hoodie with black sunglasses, Pixar-style warm cozy lighting, clean modern backdrop, no text',
    showWatermark: true,
    defaultVoice: 'vi-VN-HoaiMyNeural',
    scheduleSlots: ['11:30', '20:00']
  },
  {
    id: 'modern-tech',
    name: 'Tech & AI Creator',
    tagline: 'Hiểu sâu công nghệ trong 45 giây',
    accentColor: '#6366f1',
    characterBible:
      'Sleek minimalist futuristic editorial studio aesthetic, dark slate glassmorphism, crisp indigo and cyan highlights, photorealistic, no text',
    showWatermark: true,
    defaultVoice: 'vi-VN-NamMinhNeural',
    scheduleSlots: ['12:00', '20:30']
  },
  {
    id: 'lifestyle-real',
    name: 'Đời Sống & Tài Chính',
    tagline: 'Góc nhìn thực tế, áp dụng ngay',
    accentColor: '#f97316',
    characterBible:
      'Authentic warm sunlight photography in modern Vietnam street and cafe, 35mm shallow depth of field, natural color grading, no text',
    showWatermark: false,
    defaultVoice: 'vi-VN-HoaiMyNeural',
    scheduleSlots: ['11:30', '19:30']
  }
];

const INITIAL_SCENES: SceneItem[] = [
  {
    id: 'sc-1',
    text: 'Tại sao cùng một nội dung, kênh người ta triệu view còn bạn đăng lên chỉ lẹt đẹt vài trăm lượt xem?',
    voiceRole: 'narrator',
    visualPrompt: 'Dramatic close-up of glowing smartphone displaying low views vs viral analytics spike, moody neon editorial desk',
    durationSec: 6.5,
    motionType: 'zoomIn'
  },
  {
    id: 'sc-2',
    text: 'Sự thật phũ phàng là 73% người xem sẽ vuốt qua chỉ sau 2.5 giây đầu tiên nếu câu mở đầu quá an toàn và thiếu xung đột.',
    voiceRole: 'narrator',
    visualPrompt: 'Sleek glass warning card and falling retention curve graph floating above dark minimal workspace, dramatic rim light',
    durationSec: 8.0,
    motionType: 'panRight'
  },
  {
    id: 'sc-3',
    text: 'Thay vì chào hỏi dài dòng, hãy ném thẳng vào vấn đề gây tò mò hoặc đưa một con số trái ngược hoàn toàn với số đông.',
    voiceRole: 'narrator',
    visualPrompt: 'Split screen comparison showing boring intro crossed out vs high-energy lightning hook visual card, crisp studio lighting',
    durationSec: 8.0,
    motionType: 'zoomOut'
  },
  {
    id: 'sc-4',
    text: 'Tiếp theo, giữ nhịp chuyển cảnh mỗi 5 đến 8 giây kèm hình minh họa trực quan và giọng đọc có nhấn nhá lúc nhanh lúc chậm.',
    voiceRole: 'narrator',
    visualPrompt: 'Dynamic 3D video editing timeline and glowing audio waveform bars pulsing smoothly in cinematic dark studio',
    durationSec: 8.5,
    motionType: 'panLeft'
  },
  {
    id: 'sc-5',
    text: 'Thử áp dụng ngay công thức này cho video tiếp theo, và bình luận "Tôi làm được" nếu bạn muốn nhận thêm 10 mẫu Hook giữ chân đỉnh cao nhé!',
    voiceRole: 'narrator',
    visualPrompt: 'Creator desk glowing with floating heart, save bookmark, and celebration particles on warm golden gradient',
    durationSec: 7.0,
    motionType: 'zoomIn'
  }
];

interface SettingsState {
  geminiKey: string;
  openaiKey: string;
  studioPin: string;
  aiProvider: 'auto' | 'gemini' | 'openai';
  theme: 'light' | 'dark';
  whisprDictionary: WhisprDictionaryEntry[];
}

const DEFAULT_DICTIONARY: WhisprDictionaryEntry[] = [
  { trigger: 'cgck', replacement: 'Chuyện Gì Cũng Kể' },
  { trigger: 'cta', replacement: 'Follow và bình luận bên dưới nhé' }
];

function loadSettings(): SettingsState {
  try {
    const raw = localStorage.getItem('reelflow_settings_v3');
    const theme = (localStorage.getItem('reelflow_theme') as 'light' | 'dark') || 'dark';
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        geminiKey: String(parsed.geminiKey || ''),
        openaiKey: String(parsed.openaiKey || ''),
        studioPin: String(parsed.studioPin || ''),
        aiProvider: parsed.aiProvider || 'auto',
        theme,
        whisprDictionary: Array.isArray(parsed.whisprDictionary) ? parsed.whisprDictionary : DEFAULT_DICTIONARY
      };
    }
    return {
      geminiKey: '',
      openaiKey: '',
      studioPin: '',
      aiProvider: 'auto',
      theme,
      whisprDictionary: DEFAULT_DICTIONARY
    };
  } catch {
    return {
      geminiKey: '',
      openaiKey: '',
      studioPin: '',
      aiProvider: 'auto',
      theme: 'dark',
      whisprDictionary: DEFAULT_DICTIONARY
    };
  }
}

function persistSettings(s: SettingsState) {
  try {
    localStorage.setItem('reelflow_theme', s.theme);
    localStorage.setItem(
      'reelflow_settings_v3',
      JSON.stringify({
        geminiKey: s.geminiKey,
        openaiKey: s.openaiKey,
        studioPin: s.studioPin,
        aiProvider: s.aiProvider,
        whisprDictionary: s.whisprDictionary
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

interface StudioState {
  // Navigation & UI Modals
  activeTab: WorkspaceTab;
  theme: 'light' | 'dark';
  settingsOpen: boolean;
  whisprOpen: boolean;
  busyTask: string | null;
  capabilities: ServerCapabilities;
  toasts: ToastItem[];

  // Credentials (personal overrides if not in Vercel Env)
  geminiKey: string;
  openaiKey: string;
  studioPin: string;
  aiProvider: 'auto' | 'gemini' | 'openai';

  // Active Studio Project
  topic: string;
  title: string;
  format: ContentFormat;
  aspectRatio: AspectRatio;
  targetDurationSec: number;
  tone: ToneStyle;
  visualStyle: VisualStyle;
  cameraPreset: CameraPreset;
  anchorImageUrl?: string;
  subtitleStyle: SubtitleStyle;
  ttsEngine: TtsEngine;
  ttsEngineManuallySet: boolean;
  viVoice: 'vi-VN-HoaiMyNeural' | 'vi-VN-NamMinhNeural' | 'en-US-AriaNeural' | 'en-US-GuyNeural';
  geminiVoice: string;
  voiceEmotion: VoiceEmotion;
  voiceMastering: boolean;
  speechRate: number;
  autoVisuals: boolean;
  bgmStyle: BgmStyle;
  bgmVolume: number;
  exportQuality: ExportQuality;
  whisprDictionary: WhisprDictionaryEntry[];

  // Content Data
  scenes: SceneItem[];
  hooks: string[];
  headline: string;
  subheadline: string;
  postText: string;
  hashtags: string;
  slides: CarouselSlide[];
  activeSlideIdx: number;
  postBgImageUrl?: string;

  // Playback / Render state
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  buildVersion: number;

  // Presets, Series & Planner
  presets: BrandPreset[];
  activePresetId: string;
  plannerItems: PlannerItem[];
  seriesPlans: SeriesPlan[];
  activeSeriesContext: ActiveSeriesContext | null;

  // Actions
  setActiveTab: (tab: WorkspaceTab) => void;
  toggleTheme: () => void;
  setSettingsOpen: (open: boolean) => void;
  setWhisprOpen: (open: boolean) => void;
  setBusyTask: (task: string | null) => void;
  setCapabilities: (cap: Partial<ServerCapabilities>) => void;
  updateCredentials: (patch: Partial<Pick<SettingsState, 'geminiKey' | 'openaiKey' | 'studioPin' | 'aiProvider'>>) => void;

  showToast: (message: string, type?: ToastItem['type'], opts?: { actionLabel?: string; onAction?: () => void; duration?: number }) => void;
  dismissToast: (id: string) => void;

  setTopic: (topic: string) => void;
  setTitle: (title: string) => void;
  setFormat: (format: ContentFormat) => void;
  setAspectRatio: (ratio: AspectRatio) => void;
  setTargetDurationSec: (sec: number) => void;
  scaleScenesToDuration: (targetSec: number) => void;
  setTone: (tone: ToneStyle) => void;
  setVisualStyle: (style: VisualStyle) => void;
  setCameraPreset: (preset: CameraPreset) => void;
  setAnchorImageUrl: (url?: string) => void;
  setSubtitleStyle: (style: SubtitleStyle) => void;
  setTtsEngine: (engine: TtsEngine, manual?: boolean) => void;
  setViVoice: (voice: StudioState['viVoice']) => void;
  setGeminiVoice: (voice: string) => void;
  setVoiceEmotion: (emotion: VoiceEmotion) => void;
  setVoiceMastering: (enabled: boolean) => void;
  setSpeechRate: (rate: number) => void;
  setAutoVisuals: (enabled: boolean) => void;
  setWhisprDictionary: (entries: WhisprDictionaryEntry[]) => void;
  setBgmStyle: (bgm: BgmStyle) => void;
  setBgmVolume: (vol: number) => void;
  setExportQuality: (q: ExportQuality) => void;

  setScenes: (scenes: SceneItem[]) => void;
  updateScene: (id: string, patch: Partial<SceneItem>) => void;
  addScene: (text?: string) => void;
  removeScene: (id: string) => void;
  reorderScene: (fromIdx: number, toIdx: number) => void;

  setHooks: (hooks: string[]) => void;
  setPostFields: (patch: Partial<Pick<StudioState, 'headline' | 'subheadline' | 'postText' | 'hashtags' | 'postBgImageUrl'>>) => void;
  setSlides: (slides: CarouselSlide[]) => void;
  setActiveSlideIdx: (idx: number) => void;
  updateSlide: (idx: number, patch: Partial<CarouselSlide>) => void;

  setPlayback: (patch: Partial<Pick<StudioState, 'currentTime' | 'totalDuration' | 'isPlaying'>>) => void;
  bumpBuildVersion: () => void;

  setActivePresetId: (id: string) => void;
  updateActivePreset: (patch: Partial<BrandPreset>) => void;

  upsertPlannerItem: (item: PlannerItem) => void;
  batchUpsertPlannerItems: (items: PlannerItem[]) => void;
  movePlannerStatus: (id: string, status: PlannerItem['status']) => void;
  deletePlannerItem: (id: string) => void;
  addSeriesPlan: (plan: SeriesPlan) => void;
  updateSeriesEpisode: (seriesId: string, episodeNumber: number, patch: Partial<SeriesEpisode>) => void;
  deleteSeriesPlan: (seriesId: string) => void;
  batchUpsertSeriesPlans: (plans: SeriesPlan[]) => void;
  setActiveSeriesContext: (ctx: ActiveSeriesContext | null) => void;
  hydrateFromIdb: () => Promise<void>;
}

const initialSettings = loadSettings();
if (typeof document !== 'undefined') {
  document.documentElement.classList.toggle('dark', initialSettings.theme === 'dark');
}

export const useStudioStore = create<StudioState>((set, get) => ({
  activeTab: 'studio',
  theme: initialSettings.theme,
  settingsOpen: false,
  whisprOpen: false,
  busyTask: null,
  capabilities: {
    checked: false,
    geminiConfigured: false,
    openaiConfigured: false,
    pinRequired: false,
    viTtsAvailable: true
  },
  toasts: [],

  geminiKey: initialSettings.geminiKey,
  openaiKey: initialSettings.openaiKey,
  studioPin: initialSettings.studioPin,
  aiProvider: initialSettings.aiProvider,

  topic: '',
  title: 'Tại Sao Video Vẫn Flop Dù Làm Rất Kỹ?',
  format: 'reels',
  aspectRatio: '9:16',
  targetDurationSec: 45,
  tone: 'viral',
  visualStyle: 'kinetic-editorial',
  cameraPreset: 'auto',
  anchorImageUrl: undefined,
  subtitleStyle: 'brand-pop',
  ttsEngine: 'vi-neural',
  ttsEngineManuallySet: false,
  viVoice: 'vi-VN-HoaiMyNeural',
  geminiVoice: 'Aoede',
  voiceEmotion: 'cheerful',
  voiceMastering: true,
  speechRate: 1.05,
  autoVisuals: true,
  bgmStyle: 'upbeat',
  bgmVolume: 0.35,
  exportQuality: '1080p',
  whisprDictionary: initialSettings.whisprDictionary,

  scenes: INITIAL_SCENES,
  hooks: [],
  headline: '3 Bí Quyết Làm Reels Triệu View',
  subheadline: 'Áp dụng ngay hôm nay',
  postText: '',
  hashtags: '#reels #tiktok #sangtaonoidung #ai',
  slides: [],
  activeSlideIdx: 0,
  postBgImageUrl: undefined,

  currentTime: 0,
  totalDuration: INITIAL_SCENES.reduce((acc, s) => acc + getEffectiveSceneDuration(s), 0),
  isPlaying: false,
  buildVersion: 0,

  presets: DEFAULT_BRAND_PRESETS,
  activePresetId: DEFAULT_BRAND_PRESETS[0].id,
  plannerItems: [],
  seriesPlans: [],
  activeSeriesContext: null,

  setActiveTab: (activeTab) => set({ activeTab }),

  toggleTheme: () =>
    set((s) => {
      const next = s.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.classList.toggle('dark', next === 'dark');
      persistSettings({
        geminiKey: s.geminiKey,
        openaiKey: s.openaiKey,
        studioPin: s.studioPin,
        aiProvider: s.aiProvider,
        whisprDictionary: s.whisprDictionary,
        theme: next
      });
      return { theme: next };
    }),

  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setWhisprOpen: (whisprOpen) => set({ whisprOpen }),
  setBusyTask: (busyTask) => set({ busyTask }),
  setCapabilities: (cap) => set((s) => ({ capabilities: { ...s.capabilities, ...cap } })),

  updateCredentials: (patch) =>
    set((s) => {
      const next = {
        geminiKey: patch.geminiKey ?? s.geminiKey,
        openaiKey: patch.openaiKey ?? s.openaiKey,
        studioPin: patch.studioPin ?? s.studioPin,
        aiProvider: patch.aiProvider ?? s.aiProvider,
        whisprDictionary: s.whisprDictionary,
        theme: s.theme
      };
      persistSettings(next);
      return patch;
    }),

  showToast: (message, type = 'success', opts) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({
      toasts: [...s.toasts.slice(-2), { id, message, type, actionLabel: opts?.actionLabel, onAction: opts?.onAction }]
    }));
    const dur = opts?.duration ?? (opts?.actionLabel ? 5000 : 3200);
    setTimeout(() => get().dismissToast(id), dur);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  setTopic: (topic) => set({ topic }),
  setTitle: (title) => set({ title }),
  setFormat: (format) =>
    set({
      format,
      aspectRatio: FORMAT_META[format].defaultRatio,
      targetDurationSec: FORMAT_META[format].recommendedSec || 45
    }),
  setAspectRatio: (aspectRatio) => set({ aspectRatio }),
  setTargetDurationSec: (sec) =>
    set({ targetDurationSec: Math.max(10, Math.min(300, Math.round(sec))) }),
  scaleScenesToDuration: (targetSec) =>
    set((s) => {
      if (s.scenes.length === 0) return s;
      const clampedTarget = Math.max(10, Math.min(300, Math.round(targetSec)));
      const currentSum = s.scenes.reduce((acc, sc) => acc + getEffectiveSceneDuration(sc), 0) || s.scenes.length * 4;
      const factor = clampedTarget / currentSum;
      const next = s.scenes.map((sc) => {
        const scaled = Math.round(getEffectiveSceneDuration(sc) * factor * 10) / 10;
        const nextDur = Math.max(1.5, Math.min(30, scaled), sc.audioDurationSec || 0);
        return { ...sc, durationSec: nextDur };
      });
      return {
        targetDurationSec: clampedTarget,
        scenes: next,
        totalDuration: next.reduce((acc, sc) => acc + getEffectiveSceneDuration(sc), 0)
      };
    }),
  setTone: (tone) => set({ tone }),
  setVisualStyle: (visualStyle) => set({ visualStyle }),
  setCameraPreset: (cameraPreset) => set({ cameraPreset }),
  setAnchorImageUrl: (anchorImageUrl) => set({ anchorImageUrl }),
  setSubtitleStyle: (subtitleStyle) => set({ subtitleStyle }),
  setTtsEngine: (ttsEngine, manual = true) =>
    set((s) => ({
      ttsEngine,
      ttsEngineManuallySet: manual ? true : s.ttsEngineManuallySet,
      scenes: s.scenes.map((sc) => ({ ...sc, audioUrl: undefined }))
    })),
  setViVoice: (viVoice) =>
    set((s) => ({
      viVoice,
      scenes: s.scenes.map((sc) => ({ ...sc, audioUrl: undefined }))
    })),
  setGeminiVoice: (geminiVoice) =>
    set((s) => ({
      geminiVoice,
      scenes: s.scenes.map((sc) => ({ ...sc, audioUrl: undefined }))
    })),
  setVoiceEmotion: (voiceEmotion) =>
    set((s) => ({
      voiceEmotion,
      scenes: s.scenes.map((sc) => ({ ...sc, audioUrl: undefined }))
    })),
  setVoiceMastering: (voiceMastering) => set({ voiceMastering }),
  setSpeechRate: (speechRate) =>
    set((s) => ({
      speechRate,
      scenes: s.scenes.map((sc) => ({ ...sc, audioUrl: undefined }))
    })),
  setAutoVisuals: (autoVisuals) => set({ autoVisuals }),
  setWhisprDictionary: (whisprDictionary) =>
    set((s) => {
      persistSettings({
        geminiKey: s.geminiKey,
        openaiKey: s.openaiKey,
        studioPin: s.studioPin,
        aiProvider: s.aiProvider,
        whisprDictionary,
        theme: s.theme
      });
      return { whisprDictionary };
    }),
  setBgmStyle: (bgmStyle) => set({ bgmStyle }),
  setBgmVolume: (bgmVolume) => set({ bgmVolume }),
  setExportQuality: (exportQuality) => set({ exportQuality }),

  setScenes: (scenes) =>
    set({
      scenes,
      totalDuration: scenes.reduce((acc, sc) => acc + getEffectiveSceneDuration(sc), 0),
      currentTime: 0,
      isPlaying: false
    }),

  updateScene: (id, patch) =>
    set((s) => {
      const next = s.scenes.map((sc) => (sc.id === id ? { ...sc, ...patch } : sc));
      return {
        scenes: next,
        totalDuration: next.reduce((acc, sc) => acc + getEffectiveSceneDuration(sc), 0)
      };
    }),

  addScene: (text = '') =>
    set((s) => {
      const idx = s.scenes.length + 1;
      const newScene: SceneItem = {
        id: `sc-${Date.now()}-${idx}`,
        text,
        voiceRole: 'narrator',
        visualPrompt: '',
        durationSec: 5.0,
        motionType: idx % 2 === 0 ? 'panRight' : 'zoomIn'
      };
      const next = [...s.scenes, newScene];
      return {
        scenes: next,
        totalDuration: next.reduce((acc, sc) => acc + getEffectiveSceneDuration(sc), 0)
      };
    }),

  removeScene: (id) =>
    set((s) => {
      if (s.scenes.length <= 1) return s;
      const next = s.scenes.filter((sc) => sc.id !== id);
      return {
        scenes: next,
        totalDuration: next.reduce((acc, sc) => acc + getEffectiveSceneDuration(sc), 0)
      };
    }),

  reorderScene: (fromIdx, toIdx) =>
    set((s) => {
      if (fromIdx < 0 || toIdx < 0 || fromIdx >= s.scenes.length || toIdx >= s.scenes.length) return s;
      const next = [...s.scenes];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return { scenes: next };
    }),

  setHooks: (hooks) => set({ hooks }),
  setPostFields: (patch) => set(patch),
  setSlides: (slides) => set({ slides, activeSlideIdx: 0 }),
  setActiveSlideIdx: (activeSlideIdx) => set({ activeSlideIdx }),
  updateSlide: (idx, patch) =>
    set((s) => ({
      slides: s.slides.map((sl, i) => (i === idx ? { ...sl, ...patch } : sl))
    })),

  setPlayback: (patch) => set(patch),
  bumpBuildVersion: () => set((s) => ({ buildVersion: s.buildVersion + 1 })),

  setActivePresetId: (activePresetId) => set({ activePresetId }),
  updateActivePreset: (patch) =>
    set((s) => {
      const next = s.presets.map((p) => (p.id === s.activePresetId ? { ...p, ...patch } : p));
      idbSet('reelflow_presets_v3', next).catch(() => {});
      return { presets: next };
    }),

  upsertPlannerItem: (item) =>
    set((s) => {
      const idx = s.plannerItems.findIndex((p) => p.id === item.id);
      const next = idx >= 0 ? s.plannerItems.map((p, i) => (i === idx ? item : p)) : [item, ...s.plannerItems];
      idbSet('reelflow_planner_v3', next).catch(() => {});
      return { plannerItems: next };
    }),

  batchUpsertPlannerItems: (items) =>
    set((s) => {
      const map = new Map(s.plannerItems.map((p) => [p.id, p]));
      items.forEach((it) => map.set(it.id, it));
      const next = Array.from(map.values());
      idbSet('reelflow_planner_v3', next).catch(() => {});
      return { plannerItems: next };
    }),

  movePlannerStatus: (id, status) =>
    set((s) => {
      const next = s.plannerItems.map((p) => (p.id === id ? { ...p, status, updatedAt: new Date().toISOString() } : p));
      idbSet('reelflow_planner_v3', next).catch(() => {});
      return { plannerItems: next };
    }),

  deletePlannerItem: (id) =>
    set((s) => {
      const next = s.plannerItems.filter((p) => p.id !== id);
      idbSet('reelflow_planner_v3', next).catch(() => {});
      return { plannerItems: next };
    }),

  addSeriesPlan: (plan) =>
    set((s) => {
      const next = [plan, ...s.seriesPlans.filter((x) => x.id !== plan.id)];
      idbSet('reelflow_series_v1', next).catch(() => {});
      return { seriesPlans: next };
    }),

  updateSeriesEpisode: (seriesId, episodeNumber, patch) =>
    set((s) => {
      const next = s.seriesPlans.map((sr) =>
        sr.id !== seriesId
          ? sr
          : {
              ...sr,
              episodes: sr.episodes.map((ep) => (ep.episodeNumber === episodeNumber ? { ...ep, ...patch } : ep))
            }
      );
      idbSet('reelflow_series_v1', next).catch(() => {});
      return { seriesPlans: next };
    }),

  deleteSeriesPlan: (seriesId) =>
    set((s) => {
      const nextSeries = s.seriesPlans.filter((sr) => sr.id !== seriesId);
      const nextPlanner = s.plannerItems.filter((p) => p.seriesId !== seriesId);
      idbSet('reelflow_series_v1', nextSeries).catch(() => {});
      idbSet('reelflow_planner_v3', nextPlanner).catch(() => {});
      return {
        seriesPlans: nextSeries,
        plannerItems: nextPlanner,
        activeSeriesContext: s.activeSeriesContext?.seriesId === seriesId ? null : s.activeSeriesContext
      };
    }),

  batchUpsertSeriesPlans: (plans) =>
    set((s) => {
      const map = new Map(s.seriesPlans.map((x) => [x.id, x]));
      plans.forEach((p) => map.set(p.id, p));
      const next = Array.from(map.values());
      idbSet('reelflow_series_v1', next).catch(() => {});
      return { seriesPlans: next };
    }),

  setActiveSeriesContext: (activeSeriesContext) => set({ activeSeriesContext }),

  hydrateFromIdb: async () => {
    try {
      const [savedPlanner, savedPresets, savedSeries] = await Promise.all([
        idbGet<PlannerItem[]>('reelflow_planner_v3'),
        idbGet<BrandPreset[]>('reelflow_presets_v3'),
        idbGet<SeriesPlan[]>('reelflow_series_v1')
      ]);
      set((s) => ({
        plannerItems: Array.isArray(savedPlanner) ? savedPlanner : s.plannerItems,
        presets: Array.isArray(savedPresets) && savedPresets.length > 0 ? savedPresets : s.presets,
        seriesPlans: Array.isArray(savedSeries) ? savedSeries : s.seriesPlans
      }));
    } catch {
      // IndexedDB unavailable (private browsing), safe no-op
    }
  }
}));

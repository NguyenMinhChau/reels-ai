export type WorkspaceTab = 'studio' | 'voice' | 'seo' | 'cap' | 'planner';

export type AspectRatio = '9:16' | '4:5' | '1:1' | '16:9';

export type ContentFormat =
  | 'reels'
  | 'story'
  | 'long-video'
  | 'carousel'
  | 'post-image'
  | 'post-text';

export type VisualStyle =
  | 'kinetic-editorial'
  | 'neon-cyber'
  | 'warm-story'
  | 'minimal-swiss'
  | 'ai-image';

export type VoiceRole = 'auto' | 'narrator' | 'male' | 'female' | 'character';

export type TtsEngine = 'vi-neural' | 'gemini-tts' | 'openai-tts' | 'browser-speech';

export type VoiceEmotion = 'natural' | 'cheerful' | 'warm' | 'dramatic' | 'funny';

export type BgmStyle = 'upbeat' | 'chill' | 'story' | 'tension' | 'custom' | 'none';

export type SubtitleStyle = 'modern-pill' | 'brand-pop' | 'minimal' | 'off';

export type ExportQuality = '1080p' | '720p' | '540p';

export type ToneStyle = 'viral' | 'story' | 'comedy' | 'drama' | 'educational';

export type CameraPreset = 'auto' | 'closeup' | 'wide-cinematic' | 'dolly-zoom' | 'golden-hour' | 'neon-night';

export type ArtworkPose =
  | 'standing'
  | 'pointing'
  | 'running'
  | 'cheering'
  | 'sitting'
  | 'desk-work'
  | 'holding-phone'
  | 'thinking'
  | 'shrug';

export type ArtworkShot = 'full' | 'bust' | 'closeup';
export type ArtworkAccessory = 'none' | 'glasses' | 'headphones' | 'cap';

export interface SceneArtworkElement {
  kind:
    | 'glow'
    | 'rect'
    | 'roundedRect'
    | 'circle'
    | 'ellipse'
    | 'polygon'
    | 'line'
    | 'character'
    | 'symbol'
    | 'badge'
    | 'chart'
    | 'speechBubble'
    | 'chatCard'
    | 'counter'
    | 'splitPanel'
    | 'desk'
    | 'phoneMockup'
    | 'browserCard'
    | 'kineticQuote'
    | 'checklist'
    | 'progressRing';
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  r?: number;
  rx?: number;
  ry?: number;
  x2?: number;
  y2?: number;
  points?: Array<[number, number]>;
  values?: number[];
  items?: string[];
  value?: number;
  chartKind?: 'line-up' | 'line-down' | 'bars';
  color?: string;
  color2?: string;
  opacity?: number;
  strokeWidth?: number;
  text?: string;
  subtext?: string;
  scale?: number;
  rotate?: number;
  mood?: 'confident' | 'happy' | 'stressed' | 'surprised' | 'thinking' | 'celebrate';
  pose?: ArtworkPose;
  shot?: ArtworkShot;
  accessory?: ArtworkAccessory;
  flipX?: boolean;
  isMale?: boolean;
  shirtColor?: string;
  hairColor?: string;
  anim?: 'none' | 'bob' | 'float' | 'pulse' | 'sway' | 'spin' | 'slideLeft' | 'slideRight' | 'rise';
  revealAt?: number;
  exitAt?: number;
}

export interface AiSceneArtwork {
  bgTop: string;
  bgBottom: string;
  glow?: string;
  ambiance?: 'none' | 'rain' | 'snow' | 'sparkles' | 'hearts' | 'speed' | 'leaves';
  layoutPattern?: 'hero-story' | 'split-versus' | 'desk-work' | 'chart-focus' | 'chat-reaction' | 'street-motion';
  cameraMove?: 'none' | 'zoomIn' | 'zoomOut' | 'panLeft' | 'panRight';
  elements: SceneArtworkElement[];
}

export interface SceneItem {
  id: string;
  text: string;
  voiceRole: VoiceRole;
  visualPrompt: string;
  durationSec: number;
  mediaUrl?: string;
  mediaKind?: 'image' | 'video';
  audioUrl?: string;
  audioDurationSec?: number;
  speechProgressLut?: number[];
  aiArtwork?: AiSceneArtwork;
  motionType?: 'zoomIn' | 'zoomOut' | 'panLeft' | 'panRight';
}

export interface CarouselSlide {
  id: string;
  headline: string;
  subheadline: string;
  body: string;
  visualPrompt: string;
  bgImageUrl?: string;
}

export interface BrandPreset {
  id: string;
  name: string;
  tagline: string;
  accentColor: string;
  characterBible: string;
  showWatermark: boolean;
  defaultVoice: string;
  scheduleSlots: string[];
}

export type SeriesCadence = 'daily' | 'weekly';

export interface SeriesEpisode {
  episodeNumber: number;
  title: string;
  hook: string;
  coreSummary: string;
  prevRecapPrompt: string;
  nextTeaserPrompt: string;
  isFinale: boolean;
  scheduleIso: string;
  status: 'pending' | 'drafted' | 'published';
  plannerItemId?: string;
}

export interface SeriesPlan {
  id: string;
  name: string;
  topic: string;
  cadence: SeriesCadence;
  publishTime: string;
  startDateIso: string;
  tone: ToneStyle;
  targetDurationSec: number;
  episodes: SeriesEpisode[];
  createdAt: string;
}

export interface ActiveSeriesContext {
  seriesId: string;
  seriesName: string;
  episodeNumber: number;
  totalEpisodes: number;
  prevRecapPrompt: string;
  nextTeaserPrompt: string;
  isFinale: boolean;
}

export interface PlannerItem {
  id: string;
  title: string;
  format: ContentFormat;
  aspectRatio: AspectRatio;
  status: 'idea' | 'scheduled' | 'published';
  scheduleIso: string;
  hook: string;
  body: string;
  cta: string;
  hashtags: string;
  scenes: string[];
  seriesId?: string;
  episodeNumber?: number;
  totalEpisodes?: number;
  metrics?: {
    views: number;
    follows: number;
    watchTimeSec: number;
  };
  updatedAt: string;
}

export interface TrendItem {
  title: string;
  publisher: string;
  description: string;
  url: string;
  pubDate: string;
}

export interface KeywordOpportunity {
  keyword: string;
  intent: string;
  viralScore: number;
  difficulty: 'Dễ' | 'Trung bình' | 'Cao';
  hookIdea: string;
}

export interface CompetitorAuditResult {
  score: number;
  strengths: string[];
  weaknesses: string[];
  counterTitle: string;
  counterHook: string;
  counterScenes: string[];
}

export interface SeoAnalysis {
  overallScore: number;
  hookScore: number;
  pacingScore: number;
  ctaScore: number;
  wordsPerSec: number;
  estimatedSec: number;
  keywords: string[];
  warnings: string[];
  suggestions: string[];
}

export interface PlatformCaptions {
  tiktok: { title: string; caption: string; hashtags: string };
  reels: { title: string; caption: string; hashtags: string };
  shorts: { title: string; caption: string; hashtags: string };
}

export interface WhisprDictionaryEntry {
  trigger: string;
  replacement: string;
}

export interface ServerCapabilities {
  checked: boolean;
  geminiConfigured: boolean;
  openaiConfigured: boolean;
  pinRequired: boolean;
  viTtsAvailable: boolean;
}

export interface ToastItem {
  id: string;
  message: string;
  type: 'success' | 'error' | 'warning' | 'info';
  actionLabel?: string;
  onAction?: () => void;
}

import { useStudioStore } from '@/store/useStudioStore';
import type {
  ActiveSeriesContext,
  AiSceneArtwork,
  AspectRatio,
  CameraPreset,
  CarouselSlide,
  CompetitorAuditResult,
  ContentFormat,
  KeywordOpportunity,
  PlatformCaptions,
  SceneArtworkElement,
  SceneItem,
  SeriesCadence,
  SeriesEpisode,
  SeriesPlan,
  ServerCapabilities,
  ToneStyle
} from '@/types/studio';
import { FORMAT_META } from '@/lib/utils';

const GEMINI_TEXT_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] as const;
const GEMINI_FAST_ARTWORK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'] as const;
const GEMINI_IMAGE_MODELS = ['gemini-nano-banana-2.1', 'gemini-3.1-flash-image'] as const;
const GEMINI_VIDEO_MODEL = 'gemini-omni-1.2-flash';

const AUTO_SCENE_SHOTS = [
  'dramatic close-up macro angle, bold visual focal point, cinematic rim light',
  'wide-angle editorial storytelling perspective, contrasting environment depth',
  'dynamic low-angle hero framing, crisp geometric shadows, vibrant color contrast',
  'overhead flatlay or sleek 3D isometric composition, tactile visual props',
  'warm expressive atmospheric portrait shot, glowing bokeh depth, inspiring mood'
];

const CAMERA_PROMPT_MAP: Record<CameraPreset, string> = {
  auto: '',
  closeup: 'extreme close-up macro framing, shallow depth of field, crisp subject focus',
  'wide-cinematic': 'wide cinematic establishing shot, 24mm anamorphic lens, rich environmental depth',
  'dolly-zoom': 'dramatic dolly zoom perspective, dynamic foreground-background compression',
  'golden-hour': 'warm golden hour sunlight rim lighting, soft cinematic glow',
  'neon-night': 'moody cyberpunk night lighting, vibrant neon reflections, high contrast'
};

export async function fetchCapabilities(): Promise<ServerCapabilities> {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) throw new Error('Health check unavailable');
    const data = await res.json();
    const cap: ServerCapabilities = {
      checked: true,
      geminiConfigured: Boolean(data.geminiConfigured),
      openaiConfigured: Boolean(data.openaiConfigured),
      pinRequired: Boolean(data.pinRequired),
      viTtsAvailable: Boolean(data.viTtsAvailable ?? true)
    };
    const store = useStudioStore.getState();
    store.setCapabilities(cap);
    if (cap.geminiConfigured && store.geminiKey) {
      store.updateCredentials({ geminiKey: '' });
    }
    if (cap.openaiConfigured && store.openaiKey) {
      store.updateCredentials({ openaiKey: '' });
    }
    if (cap.geminiConfigured && !store.ttsEngineManuallySet && store.ttsEngine === 'vi-neural') {
      store.setTtsEngine('gemini-tts', false);
    }
    return cap;
  } catch {
    const fallback: ServerCapabilities = {
      checked: true,
      geminiConfigured: false,
      openaiConfigured: false,
      pinRequired: false,
      viTtsAvailable: true
    };
    useStudioStore.getState().setCapabilities(fallback);
    return fallback;
  }
}

function buildAuthHeaders(): Record<string, string> {
  const { geminiKey, openaiKey, studioPin } = useStudioStore.getState();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (geminiKey.trim()) headers['x-goog-api-key'] = geminiKey.trim();
  if (openaiKey.trim()) headers['x-openai-key'] = openaiKey.trim();
  if (studioPin.trim()) headers['x-studio-token'] = studioPin.trim();
  return headers;
}

function extractJsonBlock<T>(rawText: string): T {
  const clean = String(rawText || '').trim();
  const fenced = clean.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() || clean;
  const start = candidate.indexOf('{');
  if (start === -1) return JSON.parse(candidate) as T;

  // Walk balanced braces while respecting string literals so trailing commentary never breaks JSON.parse
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return JSON.parse(candidate.slice(start, i + 1)) as T;
        }
      }
    }
  }
  const lastObj = candidate.lastIndexOf('}');
  const jsonSlice = lastObj > start ? candidate.slice(start, lastObj + 1) : candidate.slice(start);
  return JSON.parse(jsonSlice) as T;
}

interface InteractionContentPart {
  type?: string;
  text?: string;
  data?: string;
  mime_type?: string;
  mimeType?: string;
}

interface InteractionResponse {
  output_text?: string;
  outputs?: InteractionContentPart[];
  steps?: Array<{ type?: string; content?: InteractionContentPart[] }>;
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; inlineData?: { data?: string; mimeType?: string } }> } }>;
}

function extractTextFromGeminiResponse(data: InteractionResponse): string {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  if (Array.isArray(data?.steps)) {
    for (let i = data.steps.length - 1; i >= 0; i--) {
      const contents = data.steps[i]?.content || [];
      const texts = contents.map((c) => c?.text || '').filter(Boolean);
      if (texts.length > 0) return texts.join('\n').trim();
    }
  }
  if (Array.isArray(data?.outputs)) {
    const texts = data.outputs.map((o) => o?.text || '').filter(Boolean);
    if (texts.length > 0) return texts.join('\n').trim();
  }
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p?.text || '').filter(Boolean).join('\n').trim();
}

function extractBinaryFromGeminiResponse(
  data: InteractionResponse,
  expectedPrefix: 'image/' | 'video/'
): string | null {
  const expectedType = expectedPrefix === 'image/' ? 'image' : 'video';
  if (Array.isArray(data?.steps)) {
    for (let i = data.steps.length - 1; i >= 0; i--) {
      for (const c of data.steps[i]?.content || []) {
        if (c?.data && (c.type === expectedType || String(c.mime_type || c.mimeType || '').startsWith(expectedPrefix))) {
          const fallbackMime = expectedPrefix === 'image/' ? 'image/png' : 'video/mp4';
          return `data:${c.mime_type || c.mimeType || fallbackMime};base64,${c.data}`;
        }
      }
    }
  }
  if (Array.isArray(data?.outputs)) {
    for (const o of data.outputs) {
      if (o?.data && (o.type === expectedType || String(o.mime_type || o.mimeType || '').startsWith(expectedPrefix))) {
        const fallbackMime = expectedPrefix === 'image/' ? 'image/png' : 'video/mp4';
        return `data:${o.mime_type || o.mimeType || fallbackMime};base64,${o.data}`;
      }
    }
  }
  for (const part of data?.candidates?.[0]?.content?.parts || []) {
    if (part?.inlineData?.data) {
      const fallbackMime = expectedPrefix === 'image/' ? 'image/png' : 'video/mp4';
      return `data:${part.inlineData.mimeType || fallbackMime};base64,${part.inlineData.data}`;
    }
  }
  return null;
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mimeType: m[1], base64: m[2] };
}

function createAttemptSignal(outer?: AbortSignal, timeoutMs = 12000): { signal: AbortSignal; cleanup: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('Request timeout')), timeoutMs);
  const onOuterAbort = () => ctrl.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) ctrl.abort(outer.reason);
    else outer.addEventListener('abort', onOuterAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    }
  };
}

async function callStructuredAi<T>(
  prompt: string,
  opts?: { signal?: AbortSignal; useSearch?: boolean; fastFirst?: boolean }
): Promise<T> {
  const { aiProvider, geminiKey, openaiKey, capabilities } = useStudioStore.getState();
  const headers = buildAuthHeaders();
  const modelsOrder = opts?.fastFirst ? GEMINI_FAST_ARTWORK_MODELS : GEMINI_TEXT_MODELS;

  const tryGemini = async () => {
    let lastErr: Error | null = null;
    for (const model of modelsOrder) {
      if (!opts?.fastFirst) {
        const { signal: attSig, cleanup } = createAttemptSignal(opts?.signal, 9000);
        try {
          const interRes = await fetch('/api/gemini?sub=interactions', {
            method: 'POST',
            headers,
            signal: attSig,
            body: JSON.stringify({
              model,
              input: prompt,
              ...(opts?.useSearch ? { tools: [{ type: 'google_search' }] } : {}),
              response_format: {
                type: 'text',
                mime_type: 'application/json'
              }
            })
          });
          if (interRes.ok) {
            const data = (await interRes.json()) as InteractionResponse;
            const text = extractTextFromGeminiResponse(data);
            if (text) return extractJsonBlock<T>(text);
          } else if (interRes.status === 401 || interRes.status === 403) {
            const errJson = await interRes.json().catch(() => ({}));
            throw new Error(errJson?.error?.message || `Gemini HTTP ${interRes.status}`);
          } else if (interRes.status === 503 || interRes.status === 429 || interRes.status === 404) {
            const errJson = await interRes.json().catch(() => ({}));
            lastErr = new Error(errJson?.error?.message || `Gemini HTTP ${interRes.status}`);
            continue;
          }
        } catch (err) {
          if (opts?.signal?.aborted) throw err;
          lastErr = err instanceof Error ? err : new Error(String(err));
          continue;
        } finally {
          cleanup();
        }
      }

      const { signal: gcSig, cleanup: gcCleanup } = createAttemptSignal(opts?.signal, 15000);
      try {
        const gcRes = await fetch(`/api/gemini?sub=models/${model}:generateContent`, {
          method: 'POST',
          headers,
          signal: gcSig,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.8,
              responseMimeType: 'application/json'
            }
          })
        });
        if (gcRes.ok) {
          const data = (await gcRes.json()) as InteractionResponse;
          const text = extractTextFromGeminiResponse(data);
          if (text) return extractJsonBlock<T>(text);
        }
        const errJson = await gcRes.json().catch(() => ({}));
        const rawMsg = errJson?.error?.message || `Gemini HTTP ${gcRes.status}`;
        if (gcRes.status === 401 || gcRes.status === 403) {
          throw new Error(`API Key hoặc Studio PIN chưa hợp lệ: ${rawMsg}`);
        }
        if (gcRes.status === 429) {
          lastErr = new Error('Gemini đang chạm giới hạn lượt gọi (429 Quota). Hãy đợi 30-60s hoặc kiểm tra hạn mức AI Studio.');
          continue;
        }
        lastErr = new Error(rawMsg);
      } catch (err) {
        if (opts?.signal?.aborted) throw err;
        lastErr = err instanceof Error ? err : new Error(String(err));
        continue;
      } finally {
        gcCleanup();
      }
    }
    throw lastErr || new Error('Gemini không phản hồi');
  };

  const tryOpenAi = async () => {
    const res = await fetch('/api/openai?endpoint=chat/completions', {
      method: 'POST',
      headers,
      signal: opts?.signal,
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: 'Bạn là biên kịch & chuyên gia SEO video. Luôn trả về duy nhất JSON hợp lệ.' },
          { role: 'user', content: prompt }
        ],
        response_format: { type: 'json_object' },
        temperature: 0.8
      })
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson?.error?.message || `OpenAI HTTP ${res.status}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content || '';
    return extractJsonBlock<T>(text);
  };

  const canGemini = Boolean(capabilities.geminiConfigured || geminiKey.trim());
  const canOpenAi = Boolean(capabilities.openaiConfigured || openaiKey.trim());

  if (aiProvider === 'openai') return tryOpenAi();
  if (aiProvider === 'gemini') return tryGemini();
  if (canGemini) {
    try {
      return await tryGemini();
    } catch (err) {
      if (canOpenAi) return await tryOpenAi();
      throw err;
    }
  }
  if (canOpenAi) return tryOpenAi();

  return tryGemini();
}

export async function testGeminiConnection(keyOverride?: string, pinOverride?: string): Promise<string> {
  const { geminiKey, studioPin } = useStudioStore.getState();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const k = (keyOverride ?? geminiKey).trim();
  const p = (pinOverride ?? studioPin).trim();
  if (k) headers['x-goog-api-key'] = k;
  if (p) headers['x-studio-token'] = p;

  let lastErr = '';
  for (const model of GEMINI_TEXT_MODELS) {
    const res = await fetch('/api/gemini?sub=interactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        input: 'Reply with OK'
      })
    });
    if (res.ok) return model;
    const err = await res.json().catch(() => ({}));
    lastErr = err?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) throw new Error(lastErr);
  }
  throw new Error(lastErr || 'Không kết nối được Gemini');
}

export interface GeneratedPackResult {
  title: string;
  headline: string;
  subheadline: string;
  hooks: string[];
  scenes: SceneItem[];
  slides: CarouselSlide[];
  postText: string;
  hashtags: string;
}

export async function generateScriptPack(params: {
  topic: string;
  format: ContentFormat;
  tone: ToneStyle;
  aspectRatio: AspectRatio;
  targetDurationSec?: number;
  characterBible?: string;
  seriesContext?: ActiveSeriesContext | null;
  signal?: AbortSignal;
}): Promise<GeneratedPackResult> {
  const fmt = FORMAT_META[params.format];
  const isCar = params.format === 'carousel';
  const targetSec = Math.max(15, Math.min(300, params.targetDurationSec || fmt.recommendedSec || 45));
  const count = fmt.isVideo
    ? Math.max(3, Math.min(14, Math.round(targetSec / 7)))
    : fmt.defaultScenes || 5;
  const avgSec = Math.round((targetSec / count) * 10) / 10;
  const targetWordsPerScene = Math.max(14, Math.min(45, Math.round(avgSec * 2.7)));

  const sc = params.seriesContext;
  const seriesPromptBlock = sc
    ? `\nCHẾ ĐỘ CHUỖI SERIES LIÊN TẬP (BẮT BUỘC TUÂN THỦ):
- Đây là Tập ${sc.episodeNumber}/${sc.totalEpisodes} thuộc chuỗi Series "${sc.seriesName}".
- MỞ ĐẦU (Cảnh 1): ${
        sc.episodeNumber === 1
          ? `Giới thiệu mở màn chuỗi Series "${sc.seriesName}" (${sc.totalEpisodes} tập) kèm hook cuốn hút ngay 3 giây đầu.`
          : `BẮT BUỘC nhắc lại ngắn gọn nội dung Tập ${sc.episodeNumber - 1} để gợi nhớ ("${sc.prevRecapPrompt}"), rồi nối mượt vào bài học hôm nay.`
      }
- KẾT THÚC (Cảnh ${count}): ${
        sc.isFinale || sc.episodeNumber >= sc.totalEpisodes
          ? `Đây là TẬP CUỐI (${sc.episodeNumber}/${sc.totalEpisodes}) — BẮT BUỘC tổng kết lại hành trình cả Series và tuyên bố khép lại chuỗi "${sc.seriesName}" một cách truyền cảm hứng.`
          : `BẮT BUỘC hé lộ 1 ý tưởng/câu hỏi gây tò mò cho Tập ${sc.episodeNumber + 1} ("${sc.nextTeaserPrompt}") và kêu gọi Follow để đón xem tập tiếp theo.`
      }\n`
    : '';

  const prompt = `Bạn là biên kịch triệu view & đạo diễn sáng tạo video ngắn/dài tiếng Việt hàng đầu.
Chủ đề: "${params.topic}"
Định dạng: ${fmt.label} (${params.aspectRatio})
Phong cách: ${params.tone}
${fmt.isVideo ? `Tổng thời lượng mục tiêu: ~${targetSec} giây (${count} cảnh, mỗi cảnh khoảng ${avgSec} giây / ~${targetWordsPerScene} từ tiếng Việt tự nhiên).` : ''}
${params.characterBible ? `Brand / Visual Bible: ${params.characterBible}` : ''}
${seriesPromptBlock}

Hãy viết nội dung CÓ CHIỀU SÂU, CUỐN HÚT, giàu cảm xúc, có dẫn chứng/con số hoặc tình huống đời thực (KHÔNG viết sáo rỗng chung chung).
Trả về duy nhất JSON chính xác với cấu trúc:
{
  "title": "Tiêu đề dự án thật ấn tượng",
  "headline": "Tiêu đề lớn trên bìa/ảnh card (tối đa 10 từ, cực thu hút)",
  "subheadline": "Dòng phụ khơi gợi tò mò",
  "hooks": ["Hook 3s kiểu gây sốc/con số thật", "Hook 3s kiểu lật ngược định kiến", "Hook 3s kiểu câu chuyện đời thực"],
  "scenes": [
    ${isCar || params.format === 'post-text' ? '' : `{"text": "Lời thoại nói tự nhiên như người thật, có nhịp nhấn nhá, ~${targetWordsPerScene} từ tiếng Việt", "visualPrompt": "Detailed cinematic English scene description with subject, camera framing, lighting, mood, no text", "durationSec": ${avgSec}}`}
  ],
  "slides": [
    ${isCar ? `{"headline": "Tiêu đề slide", "subheadline": "Điểm nhấn", "body": "Nội dung sâu sắc, thực tế 2-3 câu", "visualPrompt": "Detailed English visual prompt"}` : ''}
  ],
  "postText": "Caption bài đăng lôi cuốn kèm câu hỏi kích thích bình luận",
  "hashtags": "#hashtag1 #hashtag2 #hashtag3 #hashtag4 #hashtag5"
}
Yêu cầu bắt buộc:
- ${params.format === 'post-text' ? 'scenes để mảng rỗng, tập trung viết postText cực cuốn có hook + giá trị + CTA.' : isCar ? `Tạo đúng ${count} slides sâu sắc trong mảng slides.` : `Tạo đúng ${count} cảnh theo cấu trúc giữ chân người xem: Cảnh 1 Hook cực mạnh gây tò mò -> Cảnh 2 Nỗi đau/Thực trạng cụ thể có con số -> Các cảnh giữa Phân tích nguyên nhân/Cú twist/Ví dụ thực tế -> Cảnh cuối Cao trào + CTA kích thích lưu & bình luận. Tổng thời lượng durationSec các cảnh cộng lại phải xấp xỉ ${targetSec} giây.`}
- ĐẶC BIỆT QUAN TRỌNG VỀ HÌNH ẢNH: MỖI cảnh phải có một bối cảnh, ẩn dụ thị giác, góc máy và hành động HOÀN TOÀN KHÁC NHAU (ví dụ: cảnh 1 cận cảnh ẩn dụ gây sốc, cảnh 2 đồ họa/tương phản 2 nửa, cảnh 3 bối cảnh đời thực ngoài trời/quán cà phê, cảnh 4 bàn tay thao tác/chuyển động mạnh, cảnh 5 chân dung cảm xúc). Tuyệt đối KHÔNG lặp lại cùng một bàn làm việc hay điện thoại qua nhiều cảnh.
- Chỉ trả về JSON hợp lệ.`;

  interface RawPack {
    title?: string;
    headline?: string;
    subheadline?: string;
    hooks?: string[];
    scenes?: Array<{ text?: string; visualPrompt?: string; durationSec?: number }>;
    slides?: Array<{ headline?: string; subheadline?: string; body?: string; visualPrompt?: string }>;
    postText?: string;
    hashtags?: string;
  }

  const raw = await callStructuredAi<RawPack>(prompt, { signal: params.signal });
  const ts = Date.now();
  const scenes: SceneItem[] = (Array.isArray(raw.scenes) ? raw.scenes : [])
    .filter((s) => s?.text?.trim())
    .map((s, idx) => {
      const text = String(s.text || '').trim();
      const wc = text.split(/\s+/).filter(Boolean).length;
      const estimated = Math.max(2.6, Math.round((wc / 2.65) * 10) / 10);
      const modelDur = Number(s.durationSec) || estimated;
      return {
        id: `sc-${ts}-${idx}`,
        text,
        voiceRole: 'narrator',
        visualPrompt: String(s.visualPrompt || '').trim(),
        durationSec: Math.max(2.5, Math.min(25, Math.round(Math.max(estimated, modelDur) * 10) / 10)),
        motionType: idx % 2 === 0 ? 'zoomIn' : 'panRight'
      };
    });

  const slides: CarouselSlide[] = (Array.isArray(raw.slides) ? raw.slides : []).map((sl, idx) => ({
    id: `sl-${ts}-${idx}`,
    headline: String(sl.headline || '').trim(),
    subheadline: String(sl.subheadline || '').trim(),
    body: String(sl.body || '').trim(),
    visualPrompt: String(sl.visualPrompt || '').trim()
  }));

  const scenesWithArt =
    scenes.length > 0 ? await attachArtworksToScenes(scenes, String(raw.title || params.topic).trim(), params.signal) : scenes;

  return {
    title: String(raw.title || params.topic).trim(),
    headline: String(raw.headline || raw.title || params.topic).trim(),
    subheadline: String(raw.subheadline || '').trim(),
    hooks: Array.isArray(raw.hooks) ? raw.hooks.map(String).filter(Boolean).slice(0, 4) : [],
    scenes: scenesWithArt,
    slides,
    postText: String(raw.postText || '').trim(),
    hashtags: String(raw.hashtags || '#reels #tiktok #ai').trim()
  };
}

const ARTWORK_KIND_MAP: Record<string, SceneArtworkElement['kind']> = {
  glow: 'glow',
  rect: 'rect',
  rectangle: 'rect',
  box: 'rect',
  roundedrect: 'roundedRect',
  'rounded-rect': 'roundedRect',
  rounded_rect: 'roundedRect',
  card: 'roundedRect',
  circle: 'circle',
  ellipse: 'ellipse',
  oval: 'ellipse',
  polygon: 'polygon',
  poly: 'polygon',
  shape: 'polygon',
  line: 'line',
  path: 'line',
  character: 'character',
  person: 'character',
  human: 'character',
  avatar: 'character',
  symbol: 'symbol',
  emoji: 'symbol',
  icon: 'symbol',
  sticker: 'symbol',
  prop: 'symbol',
  badge: 'badge',
  pill: 'badge',
  label: 'badge',
  tag: 'badge',
  text: 'badge',
  chart: 'chart',
  graph: 'chart',
  speechbubble: 'speechBubble',
  'speech-bubble': 'speechBubble',
  speech_bubble: 'speechBubble',
  bubble: 'speechBubble',
  chatcard: 'chatCard',
  'chat-card': 'chatCard',
  chat_card: 'chatCard',
  comment: 'chatCard',
  counter: 'counter',
  stat: 'counter',
  number: 'counter',
  splitpanel: 'splitPanel',
  'split-panel': 'splitPanel',
  split_panel: 'splitPanel',
  split: 'splitPanel',
  desk: 'desk',
  phonemockup: 'phoneMockup',
  'phone-mockup': 'phoneMockup',
  phone_mockup: 'phoneMockup',
  phone: 'phoneMockup',
  browsercard: 'browserCard',
  'browser-card': 'browserCard',
  browser_card: 'browserCard',
  browser: 'browserCard',
  kineticquote: 'kineticQuote',
  'kinetic-quote': 'kineticQuote',
  kinetic_quote: 'kineticQuote',
  quote: 'kineticQuote',
  checklist: 'checklist',
  steps: 'checklist',
  list: 'checklist',
  progressring: 'progressRing',
  'progress-ring': 'progressRing',
  progress_ring: 'progressRing',
  ring: 'progressRing',
  gauge: 'progressRing'
};

function normalizeArtworkElement(raw: Record<string, unknown>): SceneArtworkElement | null {
  const rawKind = String(raw.kind ?? raw.type ?? '')
    .trim()
    .toLowerCase();
  const kind = ARTWORK_KIND_MAP[rawKind];
  if (!kind) return null;

  const textVal = raw.text ?? raw.emoji ?? raw.icon ?? raw.label ?? raw.content;
  const subVal = raw.subtext ?? raw.subtitle ?? raw.caption;
  return {
    ...(raw as Partial<SceneArtworkElement>),
    kind,
    ...(textVal !== undefined ? { text: String(textVal) } : {}),
    ...(subVal !== undefined ? { subtext: String(subVal) } : {})
  };
}

export async function generateSceneArtworksBatch(
  scenes: SceneItem[],
  title: string,
  signal?: AbortSignal
): Promise<Record<string, AiSceneArtwork>> {
  if (scenes.length === 0) return {};
  const sceneLines = scenes
    .map((s, i) => `Cảnh ${i + 1}: Thoại="${s.text}"`)
    .join('\n');

  const prompt = `Bạn là Đạo diễn Motion Graphics 2D chuẩn Editorial (phong cách Vox / Ali Abdaal / Iman Gadzhi).
Thiết kế ${scenes.length} cảnh đồ họa chữ + mockup UI + biểu đồ + checklist HOÀN TOÀN KHÁC NHAU khớp từng câu thoại.
TUYỆT ĐỐI KHÔNG dùng nhân vật đầu tròn lặp lại và KHÔNG rải các chấm tròn/sparkles thừa.

Tiêu đề: "${title}"
Danh sách cảnh:
${sceneLines}

QUY TẮC SCHEMA JSON:
1. Bắt buộc dùng field **"kind"** và **"text"**. Vùng sân khấu: x từ 0..100, y từ 0..76.
2. Xoay vòng 6 bố cục khác hẳn nhau giữa các cảnh liền kề:
   - "phoneMockup" (x:50, y:44, w:54, h:46, text:"Tiêu đề trong màn hình", subtext:"Mô tả ngắn", color:"#6366f1")
   - "browserCard" (x:50, y:38, w:80, h:28, text:"Tiêu đề bài viết", subtext:"Chi tiết dẫn chứng", color:"#38bdf8")
   - "kineticQuote" (x:50, y:42, w:84, text:"CÂU NHẤN MẠNH ĐẮT GIÁ", subtext:"Nguồn / Giải thích", color:"#facc15")
   - "checklist" (x:50, y:44, w:80, items:["Bước 1...","Bước 2...","Bước 3..."], color:"#10b981")
   - "splitPanel" (color:"#18181b", color2:"#064e3b", text:"CÁCH CŨ ❌", subtext:"CÁCH MỚI ✅") + "kineticQuote" hoặc "counter"
   - "progressRing" (x:32, y:38, r:17, value:73, text:"ĐIỂM NHẤN", color:"#f43f5e") hoặc "chart" (x:68, y:40, w:44, h:26, chartKind:"line-down"|"line-up"|"bars", values:[...]) + "counter"
3. Kèm 1 "badge" ngắn gọn ở trên (y:15, text <= 18 ký tự) và có thể thêm "chatCard" / "speechBubble" / 1-2 "symbol" emoji lớn sắc nét đúng chủ đề câu nói.
4. "ambiance" CHỈ chọn "none" | "speed" | "rain" (KHÔNG dùng "sparkles" hay "snow"). "cameraMove": xoay vòng "zoomIn" | "zoomOut" | "panLeft" | "panRight".

Ví dụ JSON chuẩn:
{"artworks":[{"bgTop":"#090d1c","bgBottom":"#1e1b4b","ambiance":"none","cameraMove":"zoomIn","elements":[{"kind":"badge","x":50,"y":15,"color":"#facc15","text":"SỰ THẬT 73%","revealAt":0},{"kind":"progressRing","x":30,"y":42,"r":16,"value":73,"text":"RỜI BỎ","color":"#f43f5e","revealAt":0},{"kind":"chart","x":70,"y":42,"w":42,"h":26,"chartKind":"line-down","values":[90,62,38,18,10],"color":"#f43f5e","revealAt":0.15},{"kind":"kineticQuote","x":50,"y":64,"w":82,"text":"2.5 GIÂY QUYẾT ĐỊNH","color":"#f43f5e","revealAt":0.35}]}]}

Trả về duy nhất JSON:`;

  interface RawArtworkRes {
    artworks?: Array<{
      bgTop?: string;
      bgBottom?: string;
      glow?: string;
      ambiance?: AiSceneArtwork['ambiance'];
      layoutPattern?: AiSceneArtwork['layoutPattern'];
      cameraMove?: AiSceneArtwork['cameraMove'];
      elements?: Array<Record<string, unknown>>;
    }>;
  }

  const raw = await callStructuredAi<RawArtworkRes>(prompt, { signal, fastFirst: true });
  const list = Array.isArray(raw.artworks) ? raw.artworks : [];
  const result: Record<string, AiSceneArtwork> = {};
  scenes.forEach((sc, idx) => {
    const a = list[idx];
    if (a && Array.isArray(a.elements) && a.elements.length > 0) {
      const normalized = a.elements
        .map((el) => (el && typeof el === 'object' ? normalizeArtworkElement(el) : null))
        .filter((el): el is SceneArtworkElement => Boolean(el))
        .slice(0, 20);
      if (normalized.length > 0) {
        result[sc.id] = {
          bgTop: String(a.bgTop || '#0f172a'),
          bgBottom: String(a.bgBottom || '#1e1b4b'),
          glow: String(a.glow || '#6366f1'),
          ambiance: a.ambiance || 'none',
          layoutPattern: a.layoutPattern,
          cameraMove: a.cameraMove,
          elements: normalized
        };
      }
    }
  });
  return result;
}

export async function generateSeriesBlueprint(params: {
  topic: string;
  episodeCount: number;
  cadence: SeriesCadence;
  publishTime: string;
  startDateIso?: string;
  tone: ToneStyle;
  targetDurationSec: number;
}): Promise<SeriesPlan> {
  const count = Math.max(2, Math.min(30, Math.round(params.episodeCount)));
  const prompt = `Bạn là Giám đốc Nội dung chuyên thiết kế chuỗi Series video đa tập triệu view.
Chủ đề Series: "${params.topic}"
Tổng số tập: ${count} tập (Tần suất: ${params.cadence === 'daily' ? 'Mỗi ngày 1 tập' : 'Mỗi tuần 1 tập'}).
Phong cách: ${params.tone}.

YÊU CẦU LIÊN KẾT MẠCH TRUYỆN GIỮA CÁC TẬP:
- Tập 1 mở màn giới thiệu hành trình cả Series và dẫn sang Tập 2.
- Từ Tập 2 trở đi: "prevRecapPrompt" BẮT BUỘC tóm tắt ngắn gọn kết quả/vấn đề vừa giải quyết ở Tập trước để khán giả nhớ mạch.
- Từ Tập 1 đến Tập ${count - 1}: "nextTeaserPrompt" BẮT BUỘC hé lộ 1 ý tưởng/nút thắt hấp dẫn sẽ giải quyết ở Tập kế tiếp.
- Tập cuối (Tập ${count}): "isFinale": true và "nextTeaserPrompt" là thông điệp tổng kết & tuyên bố khép lại chuỗi Series.

Trả về duy nhất JSON:
{
  "seriesName": "Tên Series ngắn gọn ấn tượng",
  "episodes": [
    {
      "episodeNumber": 1,
      "title": "Tiêu đề Tập 1",
      "hook": "Câu mở đầu thu hút 3s",
      "coreSummary": "Nội dung cốt lõi của tập này (1-2 câu)",
      "prevRecapPrompt": "",
      "nextTeaserPrompt": "Gợi ý/hé lộ nội dung Tập 2",
      "isFinale": false
    }
  ]
}`;

  interface RawSeriesRes {
    seriesName?: string;
    episodes?: Array<{
      episodeNumber?: number;
      title?: string;
      hook?: string;
      coreSummary?: string;
      prevRecapPrompt?: string;
      nextTeaserPrompt?: string;
      isFinale?: boolean;
    }>;
  }

  const raw = await callStructuredAi<RawSeriesRes>(prompt);
  const start = params.startDateIso ? new Date(params.startDateIso) : new Date();
  const [hh, mm] = (params.publishTime || '20:00').split(':').map((n) => parseInt(n, 10) || 0);
  const rawList = Array.isArray(raw.episodes) ? raw.episodes : [];

  const episodes: SeriesEpisode[] = Array.from({ length: count }, (_, idx) => {
    const ep = rawList[idx] || {};
    const epNum = idx + 1;
    const isFinale = epNum === count || Boolean(ep.isFinale);
    const dt = new Date(start);
    dt.setDate(start.getDate() + (params.cadence === 'daily' ? idx : idx * 7));
    dt.setHours(hh, mm, 0, 0);

    return {
      episodeNumber: epNum,
      title: String(ep.title || `Tập ${epNum}: ${params.topic}`).trim(),
      hook: String(ep.hook || '').trim(),
      coreSummary: String(ep.coreSummary || params.topic).trim(),
      prevRecapPrompt:
        epNum === 1
          ? ''
          : String(ep.prevRecapPrompt || `Ở Tập ${epNum - 1}, chúng ta đã hoàn thành bước nền tảng trước đó.`).trim(),
      nextTeaserPrompt: isFinale
        ? String(ep.nextTeaserPrompt || `Khép lại trọn bộ ${count} tập của chuỗi Series!`).trim()
        : String(ep.nextTeaserPrompt || `Tập ${epNum + 1} sẽ đi sâu vào bước tiếp theo cực quan trọng.`).trim(),
      isFinale,
      scheduleIso: dt.toISOString(),
      status: 'pending'
    };
  });

  return {
    id: `sr-${Date.now()}`,
    name: String(raw.seriesName || params.topic).trim(),
    topic: params.topic,
    cadence: params.cadence,
    publishTime: params.publishTime || '20:00',
    startDateIso: start.toISOString(),
    tone: params.tone,
    targetDurationSec: params.targetDurationSec,
    episodes,
    createdAt: new Date().toISOString()
  };
}

async function attachArtworksToScenes(
  scenes: SceneItem[],
  title: string,
  signal?: AbortSignal
): Promise<SceneItem[]> {
  try {
    const map = await generateSceneArtworksBatch(scenes, title, signal);
    return scenes.map((sc) => (map[sc.id] ? { ...sc, aiArtwork: map[sc.id] } : sc));
  } catch {
    return scenes;
  }
}

export async function enhanceFullScriptPack(params: {
  title: string;
  topic: string;
  tone: ToneStyle;
  targetDurationSec: number;
  scenes: SceneItem[];
  characterBible?: string;
}): Promise<SceneItem[]> {
  const targetSec = Math.max(15, Math.min(300, params.targetDurationSec || 45));
  const targetCount = Math.max(params.scenes.length, Math.min(14, Math.round(targetSec / 7)));
  const avgSec = Math.round((targetSec / targetCount) * 10) / 10;
  const wordsPerScene = Math.max(15, Math.min(45, Math.round(avgSec * 2.7)));

  const currentOutline = params.scenes.map((s, i) => `Cảnh ${i + 1}: ${s.text}`).join('\n');
  const prompt = `Bạn là biên kịch triệu view chuyên nâng cấp kịch bản video ngắn/dài tiếng Việt.
Tiêu đề: "${params.title}"
Chủ đề gốc: "${params.topic || params.title}"
Phong cách: ${params.tone}
Tổng thời lượng mục tiêu: ~${targetSec} giây (${targetCount} cảnh, mỗi cảnh ~${avgSec}s / ~${wordsPerScene} từ).
${params.characterBible ? `Visual Bible: ${params.characterBible}` : ''}

Kịch bản hiện tại đang hơi nhạt hoặc ngắn:
${currentOutline}

Hãy VIẾT LẠI VÀ MỞ RỘNG thành đúng ${targetCount} cảnh cực kỳ lôi cuốn, sắc bén, có câu chuyện/tình huống cụ thể, con số gây chú ý, sự tương phản bất ngờ và lời thoại nói tự nhiên có nhấn nhá.
MỖI cảnh bắt buộc phải có \`visualPrompt\` mô tả bối cảnh, góc máy và ẩn dụ hình ảnh KHÁC BIỆT HOÀN TOÀN nhau để video sinh động, không bị lặp lại bối cảnh nhàm chán.
Trả về JSON:
{
  "scenes": [
    { "text": "Lời thoại tiếng Việt cuốn hút (~${wordsPerScene} từ)", "visualPrompt": "Rich cinematic English visual prompt, camera angle & lighting, no text", "durationSec": ${avgSec} }
  ]
}`;

  const raw = await callStructuredAi<{ scenes?: Array<{ text?: string; visualPrompt?: string; durationSec?: number }> }>(prompt);
  const ts = Date.now();
  const list = Array.isArray(raw.scenes) ? raw.scenes.filter((s) => s?.text?.trim()) : [];
  if (list.length === 0) throw new Error('AI chưa trả về kịch bản nâng cấp.');
  const mapped = list.map((s, idx) => {
    const existing = params.scenes[idx];
    const text = String(s.text || '').trim();
    const wc = text.split(/\s+/).filter(Boolean).length;
    const est = Math.max(2.6, Math.round((wc / 2.65) * 10) / 10);
    return {
      id: existing?.id || `sc-${ts}-${idx}`,
      text,
      voiceRole: existing?.voiceRole || 'narrator',
      visualPrompt: String(s.visualPrompt || existing?.visualPrompt || '').trim(),
      durationSec: Math.max(2.5, Math.min(25, Number(s.durationSec) || est)),
      motionType: existing?.motionType || (idx % 2 === 0 ? 'zoomIn' : 'panRight'),
      mediaUrl: existing?.mediaUrl,
      mediaKind: existing?.mediaKind
    };
  });
  return attachArtworksToScenes(mapped, params.title);
}

export async function rewriteSingleScene(params: {
  scene: SceneItem;
  sceneIndex: number;
  totalScenes: number;
  title: string;
  tone: ToneStyle;
  prevText?: string;
  nextText?: string;
}): Promise<{ text: string; visualPrompt: string; durationSec: number }> {
  const targetSec = Math.max(3, params.scene.durationSec || 6);
  const targetWords = Math.max(14, Math.min(45, Math.round(targetSec * 2.7)));
  const roleHint =
    params.sceneIndex === 0
      ? 'Đây là Cảnh 1 (Hook 3s đầu): phải đánh thẳng vào tò mò, sai lầm hoặc con số gây sốc.'
      : params.sceneIndex === params.totalScenes - 1
        ? 'Đây là Cảnh cuối (CTA): chốt cảm xúc mạnh và kêu gọi lưu/bình luận thật tự nhiên.'
        : 'Đây là cảnh triển khai nội dung: thêm chi tiết đắt giá, ví dụ cụ thể hoặc cú lật vấn đề.';

  const prompt = `Bạn là biên kịch triệu view tiếng Việt. Hãy viết lại cảnh này sao cho CUỐN HÚT, SÂU SẮC và GIÀU HÌNH ẢNH HƠN hẳn bản cũ.
Tiêu đề video: "${params.title}" | Phong cách: ${params.tone} | Thời lượng cảnh: ~${targetSec}s (~${targetWords} từ).
${roleHint}
${params.prevText ? `Cảnh trước: "${params.prevText}"` : ''}
Cảnh hiện tại cần nâng cấp: "${params.scene.text}"
${params.nextText ? `Cảnh sau: "${params.nextText}"` : ''}

Trả về duy nhất JSON:
{
  "text": "Lời thoại mới thật cuốn (~${targetWords} từ, tiếng Việt tự nhiên có dấu ngắt nhịp)",
  "visualPrompt": "Detailed English cinematic visual prompt matching the scene, no text"
}`;

  const raw = await callStructuredAi<{ text?: string; visualPrompt?: string }>(prompt);
  const text = String(raw.text || params.scene.text).trim();
  const wc = text.split(/\s+/).filter(Boolean).length;
  return {
    text,
    visualPrompt: String(raw.visualPrompt || params.scene.visualPrompt || '').trim(),
    durationSec: Math.max(targetSec, Math.round((wc / 2.65) * 10) / 10)
  };
}

export async function generateSceneImage(
  promptText: string,
  aspectRatio: AspectRatio,
  opts?: { cameraPreset?: CameraPreset; anchorImageUrl?: string; sceneIndex?: number; signal?: AbortSignal }
): Promise<string> {
  const headers = buildAuthHeaders();
  const camClause =
    opts?.cameraPreset && opts.cameraPreset !== 'auto'
      ? CAMERA_PROMPT_MAP[opts.cameraPreset]
      : AUTO_SCENE_SHOTS[(opts?.sceneIndex || 0) % AUTO_SCENE_SHOTS.length];
  const cleanPrompt = [promptText, camClause, 'vibrant editorial storytelling, dynamic composition, high contrast, no text, no watermark']
    .filter(Boolean)
    .join(', ');

  const anchorParts = opts?.anchorImageUrl ? parseDataUrl(opts.anchorImageUrl) : null;
  const inputPayload = anchorParts
    ? [
        {
          type: 'text',
          text: `Only keep subtle brand color palette & character vibe from reference while COMPLETELY changing background setting, camera angle, action, and visual metaphor for this distinct scene: ${cleanPrompt}`
        },
        { type: 'image', data: anchorParts.base64, mime_type: anchorParts.mimeType }
      ]
    : cleanPrompt;

  let lastErr = '';
  for (const model of GEMINI_IMAGE_MODELS) {
    const res = await fetch('/api/gemini?sub=interactions', {
      method: 'POST',
      headers,
      signal: opts?.signal,
      body: JSON.stringify({
        model,
        input: inputPayload,
        response_format: {
          type: 'image',
          mime_type: 'image/png',
          aspect_ratio: aspectRatio,
          image_size: '1K'
        }
      })
    });
    if (res.ok) {
      const data = (await res.json()) as InteractionResponse;
      const imgUrl = extractBinaryFromGeminiResponse(data, 'image/');
      if (imgUrl) return imgUrl;
    } else {
      const errJson = await res.json().catch(() => ({}));
      const rawMsg = errJson?.error?.message || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        throw new Error(`API Key hoặc Studio PIN chưa hợp lệ: ${rawMsg}`);
      }
      if (res.status === 429) {
        lastErr = 'Đã chạm giới hạn lượt vẽ ảnh AI (429 Quota). Vui lòng đợi 1 lát hoặc dùng minh họa chuyển động có sẵn.';
        continue;
      }
      lastErr = rawMsg;
    }
  }

  throw new Error(lastErr || 'Không tạo được ảnh AI.');
}

export async function generateSceneVideoClip(
  promptText: string,
  aspectRatio: AspectRatio,
  opts?: { cameraPreset?: CameraPreset; anchorImageUrl?: string; signal?: AbortSignal }
): Promise<string> {
  const headers = buildAuthHeaders();
  const camClause = opts?.cameraPreset ? CAMERA_PROMPT_MAP[opts.cameraPreset] : '';
  const cleanPrompt = [promptText, camClause, 'smooth cinematic motion, 1080p, no text, no watermark']
    .filter(Boolean)
    .join(', ');
  const videoRatio = aspectRatio === '9:16' || aspectRatio === '4:5' ? '9:16' : '16:9';

  const anchorParts = opts?.anchorImageUrl ? parseDataUrl(opts.anchorImageUrl) : null;
  const inputPayload = anchorParts
    ? [
        { type: 'text', text: cleanPrompt },
        { type: 'image', data: anchorParts.base64, mime_type: anchorParts.mimeType }
      ]
    : cleanPrompt;

  const res = await fetch('/api/gemini?sub=interactions', {
    method: 'POST',
    headers,
    signal: opts?.signal,
    body: JSON.stringify({
      model: GEMINI_VIDEO_MODEL,
      input: inputPayload,
      response_format: {
        type: 'video',
        aspect_ratio: videoRatio
      }
    })
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson?.error?.message || `Gemini Omni Video HTTP ${res.status}`);
  }
  const data = (await res.json()) as InteractionResponse;
  const videoUrl = extractBinaryFromGeminiResponse(data, 'video/');
  if (!videoUrl) throw new Error('Gemini Omni không trả về dữ liệu video.');
  return videoUrl;
}

export async function polishWhisprTranscript(
  transcript: string,
  format: ContentFormat,
  tone: ToneStyle = 'viral',
  signal?: AbortSignal
): Promise<GeneratedPackResult> {
  return generateScriptPack({
    topic: `Biến đoạn nói tự nhiên sau thành kịch bản hoàn chỉnh, giữ đúng ý chính của người nói: "${transcript}"`,
    format,
    tone,
    aspectRatio: FORMAT_META[format].defaultRatio,
    signal
  });
}

export async function transcribeAudioWithGemini(
  base64Audio: string,
  mimeType: string,
  signal?: AbortSignal
): Promise<string> {
  const headers = buildAuthHeaders();
  const res = await fetch('/api/gemini?sub=interactions', {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: GEMINI_TEXT_MODELS[0],
      input: [
        { type: 'text', text: 'Chép lại chính xác lời nói trong đoạn âm thanh này thành văn bản tiếng Việt sạch sẽ, có dấu câu tự nhiên, không giải thích thêm.' },
        { type: 'audio', data: base64Audio, mime_type: mimeType || 'audio/webm' }
      ]
    })
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson?.error?.message || `Lỗi chép lời audio (HTTP ${res.status})`);
  }
  const data = (await res.json()) as InteractionResponse;
  const text = extractTextFromGeminiResponse(data);
  if (!text) throw new Error('Không nhận diện được lời nói từ file âm thanh.');
  return text;
}

export async function translateScenesForDubbing(
  scenes: SceneItem[],
  targetLang: 'en' | 'vi' | 'ja' | 'ko',
  signal?: AbortSignal
): Promise<string[]> {
  const langLabel =
    targetLang === 'en' ? 'English' : targetLang === 'ja' ? 'Japanese' : targetLang === 'ko' ? 'Korean' : 'Vietnamese';
  const prompt = `Dịch tự nhiên lời thoại video ngắn sau sang ${langLabel}, giữ độ dài tương đương để khớp thời lượng lồng tiếng.
Danh sách câu: ${JSON.stringify(scenes.map((s) => s.text))}
Trả về JSON duy nhất: { "translations": ["câu 1", "câu 2", ...] }`;
  const res = await callStructuredAi<{ translations?: string[] }>(prompt, { signal });
  return Array.isArray(res.translations) ? res.translations.map(String) : [];
}

export async function researchSeoKeywords(
  seedKeyword: string,
  signal?: AbortSignal
): Promise<KeywordOpportunity[]> {
  const prompt = `Bạn là chuyên gia SEO TikTok / YouTube / Google (OpenSEO). Hãy nghiên cứu từ khóa mở rộng mới nhất cho chủ đề: "${seedKeyword}".
Trả về JSON duy nhất:
{
  "keywords": [
    {
      "keyword": "Từ khóa dài tiềm năng (tiếng Việt)",
      "intent": "Tìm hiểu / Giải trí / So sánh / Mua hàng",
      "viralScore": 88,
      "difficulty": "Dễ",
      "hookIdea": "Câu hook 3s đầu gợi ý cho từ khóa này"
    }
  ]
}
Tạo đúng 6 từ khóa chất lượng cao.`;
  const res = await callStructuredAi<{ keywords?: KeywordOpportunity[] }>(prompt, { signal, useSearch: true });
  return Array.isArray(res.keywords) ? res.keywords.slice(0, 8) : [];
}

export async function auditCompetitorScript(
  competitorInput: string,
  signal?: AbortSignal
): Promise<CompetitorAuditResult> {
  const prompt = `Phân tích nội dung/kịch bản đối thủ sau và tạo bản kịch bản phản công hay hơn, giữ chân tốt hơn:
"${competitorInput}"

Trả về JSON duy nhất:
{
  "score": 72,
  "strengths": ["Điểm mạnh 1", "Điểm mạnh 2"],
  "weaknesses": ["Điểm yếu giữ chân 1", "Điểm yếu 2"],
  "counterTitle": "Tiêu đề bản mới cuốn hơn",
  "counterHook": "Hook 3 giây đầu mạnh hơn",
  "counterScenes": ["Cảnh 1 (Hook)", "Cảnh 2", "Cảnh 3", "Cảnh 4", "Cảnh 5 (CTA)"]
}`;
  return callStructuredAi<CompetitorAuditResult>(prompt, { signal });
}

export async function generatePlatformCaptions(
  title: string,
  scenes: string[],
  signal?: AbortSignal
): Promise<PlatformCaptions> {
  const prompt = `Tối ưu tiêu đề, caption và hashtag chuẩn SEO cho 3 nền tảng dựa trên nội dung video sau:
Tiêu đề: "${title}"
Nội dung: "${scenes.join(' | ')}"

Trả về JSON duy nhất:
{
  "tiktok": { "title": "...", "caption": "...", "hashtags": "..." },
  "reels": { "title": "...", "caption": "...", "hashtags": "..." },
  "shorts": { "title": "...", "caption": "...", "hashtags": "..." }
}`;
  return callStructuredAi<PlatformCaptions>(prompt, { signal });
}

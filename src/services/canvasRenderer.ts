import type {
  AspectRatio,
  SceneItem,
  SubtitleStyle,
  VisualStyle
} from '@/types/studio';
import { RATIO_SPECS, getEffectiveSceneDuration, splitCaptionClauses } from '@/lib/utils';
import { drawIllustratedStoryScene } from './sceneIllustrator';

export interface MediaAssetMap {
  images: Map<string, HTMLImageElement>;
  videos: Map<string, HTMLVideoElement>;
}

const THEME_PALETTES: Record<
  VisualStyle,
  { bg1: string; bg2: string; accent: string; accent2: string; text: string; cardBg: string }
> = {
  'kinetic-editorial': {
    bg1: '#09090b',
    bg2: '#1e1b4b',
    accent: '#6366f1',
    accent2: '#f97316',
    text: '#fafafa',
    cardBg: 'rgba(255,255,255,0.06)'
  },
  'neon-cyber': {
    bg1: '#050816',
    bg2: '#0f172a',
    accent: '#22d3ee',
    accent2: '#a855f7',
    text: '#f8fafc',
    cardBg: 'rgba(34,211,238,0.08)'
  },
  'warm-story': {
    bg1: '#181412',
    bg2: '#2e1a12',
    accent: '#facc15',
    accent2: '#ea580c',
    text: '#fffdf8',
    cardBg: 'rgba(250,204,21,0.08)'
  },
  'minimal-swiss': {
    bg1: '#fafafa',
    bg2: '#e4e4e7',
    accent: '#18181b',
    accent2: '#f97316',
    text: '#09090b',
    cardBg: 'rgba(9,9,11,0.05)'
  },
  'ai-image': {
    bg1: '#09090b',
    bg2: '#18181b',
    accent: '#6366f1',
    accent2: '#f97316',
    text: '#ffffff',
    cardBg: 'rgba(255,255,255,0.08)'
  }
};

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.closePath();
}

function drawCoverMedia(
  ctx: CanvasRenderingContext2D,
  media: HTMLImageElement | HTMLVideoElement,
  mw: number,
  mh: number,
  cw: number,
  ch: number,
  scaleFactor = 1,
  offsetX = 0
) {
  if (!mw || !mh) return;
  const imgRatio = mw / mh;
  const canvasRatio = cw / ch;
  let drawW = cw;
  let drawH = ch;
  if (imgRatio > canvasRatio) {
    drawH = ch * scaleFactor;
    drawW = drawH * imgRatio;
  } else {
    drawW = cw * scaleFactor;
    drawH = drawW / imgRatio;
  }
  const dx = (cw - drawW) / 2 + offsetX;
  const dy = (ch - drawH) / 2;
  ctx.drawImage(media, dx, dy, drawW, drawH);
}

type SceneLayoutKind =
  | 'stat-hero'
  | 'split-compare'
  | 'step-stack'
  | 'editorial-browser'
  | 'kinetic-radar'
  | 'cta-finale';

interface VisualSignals {
  layout: SceneLayoutKind;
  statDisplay: string | null;
  statNumeric: number | null;
  statLabel: string;
  contrastLeft: string;
  contrastRight: string;
  keywords: string[];
  badgeTag: string;
}

function sampleSceneSpeechProgress(
  scene: SceneItem | undefined,
  sceneElapsed: number,
  activeDur: number
): number {
  const voiceDur = Math.max(0.8, scene?.audioDurationSec || activeDur);
  const rawTimeNorm = Math.max(0, Math.min(1, sceneElapsed / voiceDur));
  const lut = scene?.speechProgressLut;
  if (lut && lut.length > 2) {
    const pos = rawTimeNorm * (lut.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(lut.length - 1, lo + 1);
    return lut[lo] + (lut[hi] - lut[lo]) * (pos - lo);
  }
  return rawTimeNorm;
}

function extractVisualSignals(
  scene: SceneItem | undefined,
  sceneIdx: number,
  totalScenes: number
): VisualSignals {
  const rawText = (scene?.text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
  const lower = rawText.toLowerCase();

  // Extract hero stat (e.g., 73%, 2.5 giây, 3 bước, 10x, 24h)
  const statMatch = rawText.match(/(\d+(?:[.,]\d+)?)\s*(%|giây|s|phút|giờ|bước|mẫu|bí quyết|triệu|tỷ|k|x|lần)?/i);
  const statNumeric = statMatch ? parseFloat(statMatch[1].replace(',', '.')) : null;
  const unit = statMatch?.[2] ? statMatch[2].trim() : '';
  const statDisplay = statMatch ? `${statMatch[1]}${unit.length <= 2 ? unit : ` ${unit}`}` : null;

  // Extract meaningful clause chunks (up to 3 dynamic chips)
  const rawClauses = splitCaptionClauses(rawText, 6);
  const keywords = rawClauses
    .slice(0, 3)
    .map((c) => c.split(/\s+/).slice(0, 4).join(' '))
    .filter(Boolean);
  while (keywords.length < 3) {
    keywords.push(['Tập trung Hook', 'Nhịp chuyển cảnh', 'Tăng giữ chân'][keywords.length]);
  }

  const isCta =
    (totalScenes > 2 && sceneIdx === totalScenes - 1) ||
    /follow|theo dõi|đăng ký|bình luận|comment|lưu ngay|chia sẻ/.test(lower);
  const isContrast = /thay vì|đừng|sai lầm|flop|trái ngược|cũ|lẹt đẹt|hãy|tránh|chứ không/.test(lower);
  const hasBigStat = statNumeric !== null && (/giây|%|triệu|tỷ|lượt|x|bước|mẫu|cảnh/.test(lower) || statNumeric >= 10);

  // Rotate distinct layouts across sceneIdx so consecutive scenes NEVER repeat the same composition
  let layout: SceneLayoutKind;
  if (isCta) {
    layout = 'cta-finale';
  } else if (isContrast && sceneIdx % 2 === 0) {
    layout = 'split-compare';
  } else if (hasBigStat && sceneIdx % 2 === 1) {
    layout = 'stat-hero';
  } else {
    const cycle: SceneLayoutKind[] = ['editorial-browser', 'stat-hero', 'split-compare', 'step-stack', 'kinetic-radar'];
    layout = cycle[sceneIdx % cycle.length];
    if (layout === 'stat-hero' && !statDisplay) {
      layout = sceneIdx % 2 === 0 ? 'kinetic-radar' : 'step-stack';
    }
  }

  const badgeMap: Record<SceneLayoutKind, string> = {
    'stat-hero': '📊 CON SỐ BIẾT NÓI',
    'split-compare': '⚡ TƯƠNG PHẢN ĐỐI LẬP',
    'step-stack': '🛠️ HÀNH ĐỘNG CỤ THỂ',
    'editorial-browser': sceneIdx === 0 ? '🔥 HOOK 3 GIÂY ĐẦU' : '📱 THỰC CHIẾN NGAY',
    'kinetic-radar': '🧠 TƯ DUY CỐT LÕI',
    'cta-finale': '🎯 KẾT NỐI KHÁN GIẢ'
  };

  return {
    layout,
    statDisplay,
    statNumeric,
    statLabel: unit ? `Chỉ số (${unit})` : 'Điểm nhấn chính',
    contrastLeft: isContrast ? 'Cách cũ dễ bị lướt' : 'Thiếu điểm nhấn',
    contrastRight: isContrast ? 'Cách mới giữ chân' : 'Cuốn hút ngay 3s',
    keywords,
    badgeTag: badgeMap[layout]
  };
}

function easeOutBack(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function drawSpokenCalloutOverlay(params: {
  ctx: CanvasRenderingContext2D;
  W: number;
  signals: VisualSignals;
  spokenProgress: number;
  palette: { accent: string; accent2: string; text: string };
}): void {
  const { ctx, W, signals, spokenProgress, palette } = params;
  if (!signals.statDisplay && signals.layout !== 'cta-finale') return;
  const pop = easeOutBack(Math.min(1, spokenProgress / 0.25));
  if (pop <= 0.05) return;

  const pad = Math.round(W * 0.055);
  const label = signals.statDisplay || '❤️ FOLLOW';
  ctx.save();
  ctx.font = `800 ${Math.round(W * 0.052)}px "JetBrains Mono", monospace`;
  const tw = ctx.measureText(label).width;
  const pillW = tw + 34;
  const pillH = Math.round(W * 0.095);
  const px = W - pad - pillW;
  const py = pad + 42;

  ctx.translate(px + pillW / 2, py + pillH / 2);
  ctx.scale(pop, pop);
  ctx.fillStyle = 'rgba(9,9,11,0.78)';
  drawRoundedRect(ctx, -pillW / 2, -pillH / 2, pillW, pillH, 16);
  ctx.fill();
  ctx.strokeStyle = palette.accent2;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = palette.accent2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 0, 1);
  ctx.restore();
}

export function renderVideoFrame(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  aspectRatio: AspectRatio;
  scenes: SceneItem[];
  currentTime: number;
  totalDuration: number;
  title: string;
  visualStyle: VisualStyle;
  subtitleStyle: SubtitleStyle;
  watermarkText?: string;
  assets: MediaAssetMap;
}): void {
  const { ctx, width: W, height: H, scenes, currentTime, totalDuration, visualStyle, subtitleStyle, watermarkText, assets } =
    params;
  const palette = THEME_PALETTES[visualStyle] || THEME_PALETTES['kinetic-editorial'];

  // Find active scene with exact timing & smooth transition alpha
  let elapsed = 0;
  let activeScene = scenes[0];
  let sceneIdx = 0;
  let sceneElapsed = 0;
  let activeDur = 3;
  let sceneProgress = 0;

  for (let i = 0; i < scenes.length; i++) {
    const dur = getEffectiveSceneDuration(scenes[i]);
    if (currentTime <= elapsed + dur || i === scenes.length - 1) {
      activeScene = scenes[i];
      sceneIdx = i;
      activeDur = dur;
      sceneElapsed = Math.max(0, currentTime - elapsed);
      sceneProgress = Math.max(0, Math.min(1, sceneElapsed / dur));
      break;
    }
    elapsed += dur;
  }

  // Smooth fade-in on scene transition so visuals glide instead of snapping
  const sceneEnterAlpha = Math.min(1, sceneElapsed / 0.24);

  ctx.save();

  // 1. Background gradient
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, palette.bg1);
  grad.addColorStop(1, palette.bg2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Ambient glow orbs
  const orbX = W * (0.25 + 0.5 * Math.sin(currentTime * 0.7 + sceneIdx));
  const orbY = H * (0.28 + 0.12 * Math.cos(currentTime * 0.5));
  const orb = ctx.createRadialGradient(orbX, orbY, 10, orbX, orbY, W * 0.65);
  orb.addColorStop(0, `${palette.accent}44`);
  orb.addColorStop(1, 'transparent');
  ctx.fillStyle = orb;
  ctx.fillRect(0, 0, W, H);

  // 2. Scene visual media (uploaded video/image or AI generated image)
  const vidEl = activeScene?.mediaUrl && activeScene.mediaKind === 'video' ? assets.videos.get(activeScene.id) : undefined;
  const imgEl = activeScene?.mediaUrl && activeScene.mediaKind !== 'video' ? assets.images.get(activeScene.id) : undefined;

  const motionScale =
    activeScene?.motionType === 'zoomOut'
      ? 1.12 - sceneProgress * 0.1
      : 1.02 + sceneProgress * 0.1;
  const motionShift =
    activeScene?.motionType === 'panLeft'
      ? -sceneProgress * 22
      : activeScene?.motionType === 'panRight'
        ? sceneProgress * 22
        : 0;

  const spokenProgress = sampleSceneSpeechProgress(activeScene, sceneElapsed, activeDur);
  const signals = extractVisualSignals(activeScene, sceneIdx, scenes.length);

  if (vidEl && vidEl.readyState >= 2) {
    ctx.globalAlpha = 0.25 + 0.75 * sceneEnterAlpha;
    drawCoverMedia(ctx, vidEl, vidEl.videoWidth, vidEl.videoHeight, W, H, motionScale, motionShift);
    ctx.globalAlpha = 1;
    drawSpokenCalloutOverlay({ ctx, W, signals, spokenProgress, palette });
  } else if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
    ctx.globalAlpha = 0.25 + 0.75 * sceneEnterAlpha;
    drawCoverMedia(ctx, imgEl, imgEl.naturalWidth, imgEl.naturalHeight, W, H, motionScale, motionShift);
    ctx.globalAlpha = 1;
    drawSpokenCalloutOverlay({ ctx, W, signals, spokenProgress, palette });
  } else {
    ctx.globalAlpha = 1;
    drawIllustratedStoryScene({
      ctx,
      W,
      H,
      scene: activeScene,
      sceneIdx,
      totalScenes: scenes.length,
      currentTime,
      sceneProgress,
      spokenProgress,
      palette,
      visualStyle
    });
    if (sceneIdx > 0 && sceneEnterAlpha < 1) {
      ctx.fillStyle = `rgba(9,9,11,${(1 - sceneEnterAlpha) * 0.28})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  // Scrim for crisp subtitle readability
  const scrim = ctx.createLinearGradient(0, H * 0.45, 0, H);
  scrim.addColorStop(0, 'transparent');
  scrim.addColorStop(1, visualStyle === 'minimal-swiss' ? 'rgba(255,255,255,0.88)' : 'rgba(9,9,11,0.85)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, H * 0.45, W, H * 0.55);

  // 3. Top Header Badge & Watermark
  const pad = Math.round(W * 0.06);
  ctx.font = `700 ${Math.round(W * 0.03)}px "JetBrains Mono", monospace`;
  const badgeText = `CẢNH ${sceneIdx + 1}/${Math.max(1, scenes.length)}`;
  const bw = ctx.measureText(badgeText).width + 24;
  ctx.fillStyle = visualStyle === 'minimal-swiss' ? 'rgba(24,24,27,0.9)' : 'rgba(255,255,255,0.14)';
  drawRoundedRect(ctx, pad, pad, bw, 28, 999);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, pad + 12, pad + 14);

  if (watermarkText) {
    ctx.font = `700 ${Math.round(W * 0.028)}px "Be Vietnam Pro", sans-serif`;
    ctx.fillStyle = visualStyle === 'minimal-swiss' ? 'rgba(9,9,11,0.65)' : 'rgba(255,255,255,0.72)';
    ctx.textAlign = 'right';
    ctx.fillText(watermarkText, W - pad, pad + 14);
    ctx.textAlign = 'left';
  }

  // 4. Smooth Clause-Synchronized Captions with Progressive Spoken Highlight
  if (subtitleStyle !== 'off' && activeScene?.text) {
    const cleanText = activeScene.text.replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
    const fontSize = Math.round(W * (W > H ? 0.034 : 0.05));
    ctx.font = `800 ${fontSize}px "Be Vietnam Pro", sans-serif`;

    // Split by Vietnamese clauses & wrap to 2 comfortable lines instead of jerky 5-word shards
    const maxWords = W > H ? 14 : 10;
    const chunks = splitCaptionClauses(cleanText, maxWords);

    // Sync subtitle timeline using real PCM vocal-energy LUT (fallback linear if no LUT yet)
    // (spokenProgress is already computed above and shared with dynamic visuals!)

    // Weight clauses by spoken character count (ignoring punctuation/spaces)
    const weights = chunks.map((c) => Math.max(3, c.replace(/[\s,.;:!?\u2014\u2013]/g, '').length));
    const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;

    let chunkIdx = chunks.length - 1;
    let chunkStartFrac = 0;
    let chunkSpanFrac = 1;
    let accFrac = 0;
    for (let i = 0; i < chunks.length; i++) {
      const spanFrac = weights[i] / totalWeight;
      if (spokenProgress <= accFrac + spanFrac || i === chunks.length - 1) {
        chunkIdx = i;
        chunkStartFrac = accFrac;
        chunkSpanFrac = Math.max(0.05, spanFrac);
        break;
      }
      accFrac += spanFrac;
    }

    const currentChunk = chunks[chunkIdx] || cleanText;
    const chunkProgress = Math.max(0, Math.min(1, (spokenProgress - chunkStartFrac) / chunkSpanFrac));
    const chunkFade = Math.min(1, Math.max(0.35, chunkProgress / 0.12 + 0.35));

    const lines = wrapLines(ctx, currentChunk, W - pad * 2.2).slice(0, 3);
    const lineHeight = fontSize * 1.34;
    const baseBottom = H - (H > W ? H * 0.15 : H * 0.11);
    const startY = baseBottom - (lines.length - 1) * lineHeight;

    // Count cumulative words to progressively highlight what is currently being spoken
    const totalChunkWords = lines.reduce((sum, l) => sum + l.split(/\s+/).filter(Boolean).length, 0);
    const spokenWords = Math.max(1, Math.ceil(chunkProgress * totalChunkWords));
    let wordCounter = 0;

    ctx.save();
    ctx.globalAlpha = chunkFade;
    ctx.textBaseline = 'middle';

    lines.forEach((ln, li) => {
      const y = startY + li * lineHeight;
      const lineWords = ln.split(/\s+/).filter(Boolean);
      const lineWidth = ctx.measureText(ln).width;

      if (subtitleStyle === 'brand-pop') {
        const pillW = lineWidth + 28;
        ctx.fillStyle = visualStyle === 'minimal-swiss' ? 'rgba(24,24,27,0.88)' : 'rgba(9,9,11,0.72)';
        drawRoundedRect(ctx, W / 2 - pillW / 2, y - lineHeight * 0.45, pillW, lineHeight * 0.9, 12);
        ctx.fill();
        ctx.strokeStyle = `${palette.accent}88`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else if (subtitleStyle === 'modern-pill') {
        const pillW = lineWidth + 28;
        ctx.fillStyle = 'rgba(9,9,11,0.78)';
        drawRoundedRect(ctx, W / 2 - pillW / 2, y - lineHeight * 0.45, pillW, lineHeight * 0.9, 12);
        ctx.fill();
      }

      // Draw words left-to-right centered cleanly so active word glows without layout jump
      let xCursor = W / 2 - lineWidth / 2;
      ctx.textAlign = 'left';
      const spaceW = ctx.measureText(' ').width;

      lineWords.forEach((w, wi) => {
        wordCounter++;
        const wWidth = ctx.measureText(w).width;
        const isCurrent = wordCounter === spokenWords && chunkProgress < 0.98;
        const isSpoken = wordCounter <= spokenWords;

        if (subtitleStyle === 'minimal') {
          ctx.lineWidth = 5;
          ctx.strokeStyle = 'rgba(0,0,0,0.88)';
          ctx.strokeText(w, xCursor, y);
        }

        if (subtitleStyle === 'brand-pop' && isCurrent) {
          // Highlight current spoken word smoothly
          ctx.fillStyle = palette.accent;
          drawRoundedRect(ctx, xCursor - 5, y - lineHeight * 0.36, wWidth + 10, lineHeight * 0.72, 7);
          ctx.fill();
          ctx.fillStyle = visualStyle === 'warm-story' ? '#181412' : '#ffffff';
        } else if (isSpoken) {
          ctx.fillStyle = '#ffffff';
        } else {
          ctx.fillStyle = 'rgba(255,255,255,0.62)';
        }

        ctx.fillText(w, xCursor, y);
        xCursor += wWidth + (wi < lineWords.length - 1 ? spaceW : 0);
      });
    });

    ctx.textAlign = 'left';
    ctx.restore();
  }

  // 5. Bottom timeline progress bar
  const pct = totalDuration > 0 ? Math.min(1, currentTime / totalDuration) : 0;
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(0, H - 5, W, 5);
  const pGrad = ctx.createLinearGradient(0, 0, W, 0);
  pGrad.addColorStop(0, palette.accent);
  pGrad.addColorStop(1, palette.accent2);
  ctx.fillStyle = pGrad;
  ctx.fillRect(0, H - 5, W * pct, 5);

  ctx.restore();
}

export function renderPostCardFrame(params: {
  ctx: CanvasRenderingContext2D;
  aspectRatio: AspectRatio;
  headline: string;
  subheadline?: string;
  body?: string;
  slideIndex?: number;
  totalSlides?: number;
  visualStyle: VisualStyle;
  bgImage?: HTMLImageElement | null;
  watermarkText?: string;
}): void {
  const spec = RATIO_SPECS[params.aspectRatio];
  const W = spec.w * 2;
  const H = spec.h * 2;
  const { ctx, visualStyle } = params;
  const palette = THEME_PALETTES[visualStyle] || THEME_PALETTES['kinetic-editorial'];

  ctx.save();
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, palette.bg1);
  grad.addColorStop(1, palette.bg2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  if (params.bgImage && params.bgImage.complete && params.bgImage.naturalWidth > 0) {
    ctx.globalAlpha = 0.42;
    drawCoverMedia(ctx, params.bgImage, params.bgImage.naturalWidth, params.bgImage.naturalHeight, W, H, 1.02, 0);
    ctx.globalAlpha = 1;
  }

  const pad = Math.round(W * 0.08);
  if (params.totalSlides && params.totalSlides > 1) {
    ctx.font = `700 ${Math.round(W * 0.032)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = palette.accent;
    ctx.fillText(`SLIDE ${(params.slideIndex ?? 0) + 1} / ${params.totalSlides}`, pad, pad + 18);
  }

  ctx.fillStyle = palette.text;
  ctx.font = `900 ${Math.round(W * 0.072)}px "Be Vietnam Pro", sans-serif`;
  const headLines = wrapLines(ctx, params.headline, W - pad * 2).slice(0, 4);
  let y = H * 0.34;
  headLines.forEach((ln) => {
    ctx.fillText(ln, pad, y);
    y += W * 0.088;
  });

  if (params.subheadline || params.body) {
    ctx.font = `500 ${Math.round(W * 0.04)}px "Be Vietnam Pro", sans-serif`;
    ctx.fillStyle = visualStyle === 'minimal-swiss' ? '#3f3f46' : '#d4d4d8';
    const subLines = wrapLines(ctx, params.body || params.subheadline || '', W - pad * 2).slice(0, 5);
    y += 18;
    subLines.forEach((ln) => {
      ctx.fillText(ln, pad, y);
      y += W * 0.056;
    });
  }

  if (params.watermarkText) {
    ctx.font = `700 ${Math.round(W * 0.03)}px "Be Vietnam Pro", sans-serif`;
    ctx.fillStyle = palette.accent;
    ctx.fillText(params.watermarkText, pad, H - pad);
  }

  ctx.restore();
}

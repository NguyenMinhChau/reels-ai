import type {
  AspectRatio,
  SceneItem,
  SubtitleStyle,
  VisualStyle
} from '@/types/studio';
import { RATIO_SPECS, getEffectiveSceneDuration, splitCaptionClauses } from '@/lib/utils';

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

function drawProceduralSceneIllustration(params: {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
  scene: SceneItem | undefined;
  sceneIdx: number;
  totalScenes: number;
  currentTime: number;
  sceneProgress: number;
  spokenProgress: number;
  palette: { bg1: string; bg2: string; accent: string; accent2: string; text: string; cardBg: string };
  visualStyle: VisualStyle;
}): void {
  const { ctx, W, H, scene, sceneIdx, totalScenes, currentTime, sceneProgress, spokenProgress, palette, visualStyle } = params;
  const isLight = visualStyle === 'minimal-swiss';
  const signals = extractVisualSignals(scene, sceneIdx, totalScenes);

  const cx = W / 2;
  const cardW = W * 0.88;
  const cardH = Math.min(H * 0.50, W > H ? H * 0.62 : 440);
  const cy = H > W ? H * 0.41 : H * 0.43;
  const cardLeft = cx - cardW / 2;
  const cardTop = cy - cardH / 2;

  ctx.save();
  // Stage card container with crisp border + animated perspective glow
  ctx.fillStyle = palette.cardBg;
  drawRoundedRect(ctx, cardLeft, cardTop, cardW, cardH, 28);
  ctx.fill();
  ctx.strokeStyle = `${palette.accent}66`;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  drawRoundedRect(ctx, cardLeft, cardTop, cardW, cardH, 28);
  ctx.clip();

  // Dynamic diagonal light sweep synchronized to scene movement
  const sweepX = cardLeft - cardW * 0.4 + sceneProgress * cardW * 1.8;
  const sweepG = ctx.createLinearGradient(sweepX - 80, cardTop, sweepX + 80, cardTop + cardH);
  sweepG.addColorStop(0, 'transparent');
  sweepG.addColorStop(0.5, isLight ? 'rgba(99,102,241,0.08)' : 'rgba(255,255,255,0.06)');
  sweepG.addColorStop(1, 'transparent');
  ctx.fillStyle = sweepG;
  ctx.fillRect(cardLeft, cardTop, cardW, cardH);

  // Subtle animated blueprint dots
  ctx.fillStyle = isLight ? 'rgba(9,9,11,0.08)' : 'rgba(255,255,255,0.07)';
  const dotStep = Math.max(24, Math.round(cardW / 12));
  for (let x = cardLeft + 18; x < cardLeft + cardW - 10; x += dotStep) {
    for (let y = cardTop + 18; y < cardTop + cardH - 10; y += dotStep) {
      ctx.beginPath();
      ctx.arc(x, y, 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Top section chip inside visual stage
  ctx.font = `700 ${Math.round(Math.max(10, cardW * 0.028))}px "JetBrains Mono", monospace`;
  const chipW = ctx.measureText(signals.badgeTag).width + 24;
  ctx.fillStyle = `${palette.accent}28`;
  drawRoundedRect(ctx, cx - chipW / 2, cardTop + 16, chipW, 26, 999);
  ctx.fill();
  ctx.fillStyle = palette.accent2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(signals.badgeTag, cx, cardTop + 29);

  const stageTop = cardTop + 56;
  const stageH = cardH - 88;
  const stageCy = stageTop + stageH * 0.48;
  const unitR = Math.min(cardW, stageH) * 0.28;

  if (signals.layout === 'stat-hero') {
    // 1. Giant animated counter + ring gauge + trend sparkline
    const fillProg = easeOutBack(Math.min(1, 0.15 + spokenProgress * 0.95));
    const numVal = signals.statNumeric ?? 73;
    const isInt = Number.isInteger(numVal);
    const liveNum = numVal * Math.min(1, 0.2 + spokenProgress * 0.95);
    const formattedNum = isInt ? Math.round(liveNum) : liveNum.toFixed(1);
    const suffix = signals.statDisplay?.replace(/[\d.,\s]+/, '') || '%';

    // Outer progress ring
    const ringR = unitR * 1.12;
    ctx.strokeStyle = isLight ? 'rgba(9,9,11,0.12)' : 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, stageCy - 18, ringR, 0, Math.PI * 2);
    ctx.stroke();

    const arcG = ctx.createLinearGradient(cx - ringR, stageCy - ringR, cx + ringR, stageCy + ringR);
    arcG.addColorStop(0, palette.accent);
    arcG.addColorStop(1, '#10b981');
    ctx.strokeStyle = arcG;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, stageCy - 18, ringR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(0.92, 0.15 + fillProg * 0.72));
    ctx.stroke();

    ctx.fillStyle = palette.text;
    ctx.font = `900 ${Math.round(unitR * 0.92)}px "JetBrains Mono", monospace`;
    ctx.fillText(`${formattedNum}${suffix}`, cx, stageCy - 16);

    // Trend curve along lower area
    const sparkW = cardW * 0.66;
    const sparkX0 = cx - sparkW / 2;
    const sparkY0 = cardTop + cardH - 54;
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 4;
    ctx.beginPath();
    const pts = 18;
    const maxStep = Math.max(2, Math.round(pts * Math.min(1, spokenProgress * 1.15)));
    for (let i = 0; i <= maxStep; i++) {
      const t = i / pts;
      const sx = sparkX0 + t * sparkW;
      const sy = sparkY0 - Math.pow(t, 1.4) * 34 - Math.sin(t * 9 + currentTime * 3) * 4;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();
  } else if (signals.layout === 'split-compare') {
    // 2. Animated dual contrast cards sliding cleanly synced to speech
    const cardSubW = cardW * 0.41;
    const cardSubH = stageH * 0.62;
    const leftPop = easeOutBack(Math.min(1, spokenProgress / 0.25 + 0.2));
    const rightPop = easeOutBack(Math.min(1, Math.max(0.15, (spokenProgress - 0.18) / 0.32)));

    // Left: Old / Mistake card
    ctx.save();
    ctx.translate(cx - cardW * 0.23, stageCy);
    ctx.scale(leftPop, leftPop);
    ctx.rotate(-0.04);
    ctx.fillStyle = 'rgba(244,63,94,0.18)';
    drawRoundedRect(ctx, -cardSubW / 2, -cardSubH / 2, cardSubW, cardSubH, 18);
    ctx.fill();
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fda4af';
    ctx.font = `800 ${Math.round(cardSubW * 0.14)}px "Be Vietnam Pro", sans-serif`;
    ctx.fillText('✕ CÁCH CŨ', 0, -cardSubH * 0.22);
    ctx.fillStyle = palette.text;
    ctx.font = `600 ${Math.round(cardSubW * 0.11)}px "Be Vietnam Pro", sans-serif`;
    wrapLines(ctx, signals.contrastLeft, cardSubW * 0.82).slice(0, 2).forEach((l, li) => {
      ctx.fillText(l, 0, 8 + li * 20);
    });
    ctx.restore();

    // Right: Winning / Viral card
    ctx.save();
    ctx.translate(cx + cardW * 0.23, stageCy);
    ctx.scale(rightPop, rightPop);
    ctx.rotate(0.04);
    ctx.fillStyle = 'rgba(16,185,129,0.22)';
    drawRoundedRect(ctx, -cardSubW / 2, -cardSubH / 2, cardSubW, cardSubH, 18);
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = '#6ee7b7';
    ctx.font = `800 ${Math.round(cardSubW * 0.14)}px "Be Vietnam Pro", sans-serif`;
    ctx.fillText('✓ BỨT PHÁ', 0, -cardSubH * 0.22);
    ctx.fillStyle = palette.text;
    ctx.font = `700 ${Math.round(cardSubW * 0.11)}px "Be Vietnam Pro", sans-serif`;
    wrapLines(ctx, signals.contrastRight, cardSubW * 0.82).slice(0, 2).forEach((l, li) => {
      ctx.fillText(l, 0, 8 + li * 20);
    });
    ctx.restore();
  } else if (signals.layout === 'step-stack') {
    // 3. Three animated stacked editorial cards appearing sequentially with spoken words
    const rowW = cardW * 0.82;
    const rowH = Math.min(54, stageH * 0.24);
    const startY = stageTop + stageH * 0.14;
    signals.keywords.slice(0, 3).forEach((kw, idx) => {
      const triggerAt = idx * 0.26;
      const anim = easeOutBack(Math.max(0.08, Math.min(1, (spokenProgress - triggerAt) / 0.22 + 0.15)));
      const y = startY + idx * (rowH + 12);
      ctx.save();
      ctx.translate(cx + (1 - anim) * 30, y + rowH / 2);
      ctx.globalAlpha = Math.max(0.3, Math.min(1, anim));
      ctx.fillStyle = isLight ? 'rgba(24,24,27,0.08)' : 'rgba(255,255,255,0.08)';
      drawRoundedRect(ctx, -rowW / 2, -rowH / 2, rowW, rowH, 14);
      ctx.fill();
      ctx.strokeStyle = spokenProgress >= triggerAt ? palette.accent : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Step number badge
      ctx.fillStyle = spokenProgress >= triggerAt ? palette.accent : palette.accent2;
      drawRoundedRect(ctx, -rowW / 2 + 10, -14, 34, 28, 8);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `800 13px "JetBrains Mono", monospace`;
      ctx.fillText(`0${idx + 1}`, -rowW / 2 + 27, 1);

      ctx.textAlign = 'left';
      ctx.fillStyle = palette.text;
      ctx.font = `700 ${Math.round(Math.max(13, cardW * 0.036))}px "Be Vietnam Pro", sans-serif`;
      ctx.fillText(kw, -rowW / 2 + 56, 1);
      ctx.textAlign = 'center';
      ctx.restore();
    });
  } else if (signals.layout === 'editorial-browser') {
    // 4. Floating glass smartphone mockup + live viral notification pills popping in
    const pw = Math.min(140, cardW * 0.34);
    const ph = Math.min(220, stageH * 0.78);
    ctx.save();
    ctx.translate(cx - cardW * 0.14, stageCy);
    ctx.rotate(-0.04 + 0.02 * Math.sin(currentTime * 2));
    ctx.fillStyle = isLight ? '#18181b' : '#09090b';
    drawRoundedRect(ctx, -pw / 2, -ph / 2, pw, ph, 20);
    ctx.fill();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 3;
    ctx.stroke();

    // Inner animated Reels preview bars + play button
    const innerG = ctx.createLinearGradient(0, -ph / 2, 0, ph / 2);
    innerG.addColorStop(0, `${palette.accent}55`);
    innerG.addColorStop(1, `${palette.accent2}33`);
    ctx.fillStyle = innerG;
    drawRoundedRect(ctx, -pw / 2 + 8, -ph / 2 + 8, pw - 16, ph - 16, 14);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, -8, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.moveTo(-6, -16);
    ctx.lineTo(10, -8);
    ctx.lineTo(-6, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 2 Floating notification cards popping on right side with speech
    [
      { label: `🔥 ${signals.keywords[0]}`, yOff: -42, t: 0.1, color: palette.accent },
      { label: `⚡ ${signals.keywords[1]}`, yOff: 26, t: 0.42, color: palette.accent2 }
    ].forEach((pill) => {
      const pop = easeOutBack(Math.max(0.15, Math.min(1, (spokenProgress - pill.t) / 0.25 + 0.2)));
      ctx.save();
      ctx.translate(cx + cardW * 0.16, stageCy + pill.yOff);
      ctx.scale(pop, pop);
      ctx.fillStyle = isLight ? '#ffffff' : 'rgba(24,24,27,0.92)';
      const bw = cardW * 0.44;
      drawRoundedRect(ctx, -bw / 2, -22, bw, 44, 14);
      ctx.fill();
      ctx.strokeStyle = pill.color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = palette.text;
      ctx.font = `700 ${Math.round(Math.max(11, cardW * 0.03))}px "Be Vietnam Pro", sans-serif`;
      ctx.fillText(pill.label, 0, 1);
      ctx.restore();
    });
  } else if (signals.layout === 'kinetic-radar') {
    // 5. Orbiting concept mindmap connecting 3 live spoken keywords to glowing core
    const orbitR = Math.min(cardW * 0.29, stageH * 0.34);
    const coreR = unitR * 0.56;
    const angles = [-Math.PI / 2, Math.PI / 6, (5 * Math.PI) / 6];

    // Signal beams + orbiting keyword pills
    angles.forEach((baseA, idx) => {
      const a = baseA + currentTime * 0.22;
      const nx = cx + Math.cos(a) * orbitR;
      const ny = stageCy + Math.sin(a) * orbitR * 0.78;
      const active = spokenProgress >= idx * 0.25;

      ctx.strokeStyle = active ? palette.accent2 : `${palette.accent}44`;
      ctx.lineWidth = active ? 2.5 : 1.5;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(cx, stageCy);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      ctx.setLineDash([]);

      const pop = easeOutBack(Math.max(0.35, Math.min(1, (spokenProgress - idx * 0.2) / 0.25 + 0.3)));
      ctx.save();
      ctx.translate(nx, ny);
      ctx.scale(pop, pop);
      ctx.font = `700 ${Math.round(Math.max(11, cardW * 0.029))}px "Be Vietnam Pro", sans-serif`;
      const kw = signals.keywords[idx] || '';
      const pw = Math.min(cardW * 0.44, ctx.measureText(kw).width + 24);
      ctx.fillStyle = isLight ? '#ffffff' : '#18181b';
      drawRoundedRect(ctx, -pw / 2, -17, pw, 34, 999);
      ctx.fill();
      ctx.strokeStyle = active ? palette.accent : `${palette.accent}55`;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = palette.text;
      ctx.fillText(kw, 0, 1);
      ctx.restore();
    });

    // Core node
    const coreG = ctx.createRadialGradient(cx, stageCy, 2, cx, stageCy, coreR);
    coreG.addColorStop(0, palette.accent2);
    coreG.addColorStop(1, palette.accent);
    ctx.fillStyle = coreG;
    ctx.beginPath();
    ctx.arc(cx, stageCy, coreR * (1 + 0.06 * Math.sin(currentTime * 5)), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${Math.round(coreR * 0.56)}px "JetBrains Mono", monospace`;
    ctx.fillText(`#${sceneIdx + 1}`, cx, stageCy + 1);
  } else {
    // 6. CTA Finale celebration + pulsing Follow pill + ripple tap ring
    const pulse = 1 + 0.05 * Math.sin(currentTime * 5);
    const btnW = cardW * 0.62;
    const btnH = 58;

    // Expanding tap ripple when spokenProgress > 0.35
    if (spokenProgress > 0.25) {
      const rippleP = (currentTime * 0.9) % 1;
      ctx.strokeStyle = `${palette.accent2}${Math.round((1 - rippleP) * 180).toString(16).padStart(2, '0')}`;
      ctx.lineWidth = 3;
      drawRoundedRect(
        ctx,
        cx - (btnW * (1 + rippleP * 0.18)) / 2,
        stageCy - (btnH * (1 + rippleP * 0.35)) / 2,
        btnW * (1 + rippleP * 0.18),
        btnH * (1 + rippleP * 0.35),
        999
      );
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(cx, stageCy);
    ctx.scale(pulse, pulse);
    const btnG = ctx.createLinearGradient(-btnW / 2, 0, btnW / 2, 0);
    btnG.addColorStop(0, '#ec4899');
    btnG.addColorStop(1, palette.accent2);
    ctx.fillStyle = btnG;
    drawRoundedRect(ctx, -btnW / 2, -btnH / 2, btnW, btnH, 999);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${Math.round(Math.max(15, cardW * 0.044))}px "Be Vietnam Pro", sans-serif`;
    ctx.fillText('❤️  LƯU & FOLLOW NGAY', 0, 1);
    ctx.restore();

    // Orbiting mini reaction badges
    ['🔥 Lưu ngay', '💬 Bình luận', '🔔 Theo dõi'].forEach((tag, ti) => {
      const bx = cx + (ti - 1) * (cardW * 0.27);
      const by = stageCy + 64 + Math.sin(currentTime * 3 + ti) * 5;
      ctx.fillStyle = isLight ? 'rgba(9,9,11,0.08)' : 'rgba(255,255,255,0.1)';
      drawRoundedRect(ctx, bx - cardW * 0.12, by - 14, cardW * 0.24, 28, 999);
      ctx.fill();
      ctx.fillStyle = palette.text;
      ctx.font = `700 11px "Be Vietnam Pro", sans-serif`;
      ctx.fillText(tag, bx, by + 1);
    });
  }

  // Subtle voice equalizer ribbon at the very bottom of card
  const barCount = 28;
  const barW = Math.max(3, (cardW * 0.62) / barCount - 3);
  const startX = cx - (barCount * (barW + 3)) / 2;
  const waveBaseY = cardTop + cardH - 18;
  for (let b = 0; b < barCount; b++) {
    const wave = 0.2 + 0.8 * Math.abs(Math.sin(currentTime * 6.5 + b * 0.45 + sceneIdx));
    const bh = 3 + wave * 12;
    ctx.fillStyle = b % 2 === 0 ? `${palette.accent}aa` : `${palette.accent2}aa`;
    drawRoundedRect(ctx, startX + b * (barW + 3), waveBaseY - bh / 2, barW, bh, 2);
    ctx.fill();
  }

  ctx.textAlign = 'left';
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
    ctx.globalAlpha = 0.35 + 0.65 * sceneEnterAlpha;
    drawProceduralSceneIllustration({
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
    ctx.globalAlpha = 1;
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

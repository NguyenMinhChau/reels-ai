import type { AiSceneArtwork, SceneArtworkElement, SceneItem, VisualStyle } from '@/types/studio';
import { hashString } from '@/lib/utils';

export type SceneSetting =
  | 'cafe'
  | 'city-street'
  | 'office-desk'
  | 'home-kitchen'
  | 'nature-park'
  | 'shop-market'
  | 'studio-stage';

export type CharacterMood =
  | 'confident'
  | 'surprised'
  | 'stressed'
  | 'celebrate'
  | 'dialogue'
  | 'cat';

export type EverydayProp =
  | 'coffee'
  | 'smartphone'
  | 'laptop'
  | 'money'
  | 'car-bike'
  | 'food'
  | 'clock'
  | 'house'
  | 'bag-box'
  | 'book'
  | 'camera-mic'
  | 'heart-like'
  | 'rocket-chart'
  | 'warning-alert'
  | 'sun-weather'
  | 'lightbulb-idea'
  | 'tree-plant';

export interface IllustratedScenePlan {
  setting: SceneSetting;
  mood: CharacterMood;
  isMalePrimary: boolean;
  props: EverydayProp[];
  calloutText: string;
  statText: string | null;
}

function rrect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function easeOutBack(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  return 1 + (c1 + 1) * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

/**
 * Analyzes spoken Vietnamese line + visualPrompt to stage a real-life illustrated scene
 * complete with living characters, real-world scenery, and everyday props matching what is spoken.
 */
export function analyzeIllustratedScene(
  scene: SceneItem | undefined,
  sceneIdx: number,
  totalScenes: number
): IllustratedScenePlan {
  const raw = (scene?.text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
  const combined = `${raw} ${scene?.visualPrompt || ''}`.toLowerCase();

  // 1. Choose real-world environment
  let setting: SceneSetting;
  if (/cà phê|cafe|coffee|trà sữa|bạc xỉu|quán|chill/.test(combined)) setting = 'cafe';
  else if (/đường|phố|street|xe|ô tô|xe máy|giao thông|thành phố|city|du lịch/.test(combined)) setting = 'city-street';
  else if (/nhà|phòng|home|kitchen|bếp|nấu|ăn|cơm|phở|ngủ|gia đình/.test(combined)) setting = 'home-kitchen';
  else if (/công viên|biển|cây|hoa|park|outdoor|nature|sunlight|chạy bộ|sức khỏe|thể dục/.test(combined)) setting = 'nature-park';
  else if (/mua|bán|shop|siêu thị|hàng|đơn|khách|kinh doanh|chốt|giỏ hàng/.test(combined)) setting = 'shop-market';
  else if (/văn phòng|office|desk|laptop|code|công việc|làm việc|sếp|deadline|workspace/.test(combined)) setting = 'office-desk';
  else {
    const cycle: SceneSetting[] = ['studio-stage', 'cafe', 'city-street', 'office-desk', 'nature-park'];
    setting = cycle[sceneIdx % cycle.length];
  }

  // 2. Choose character mood & cast
  let mood: CharacterMood = 'confident';
  if (/mèo|cat|tabby|thú cưng/.test(combined)) mood = 'cat';
  else if (totalScenes > 2 && sceneIdx === totalScenes - 1) mood = 'celebrate';
  else if (/hai người|bạn bè|khách hàng|sếp|nhân viên|nói chuyện|trao đổi|couple|hỏi|cùng/.test(combined)) mood = 'dialogue';
  else if (/mệt|kiệt sức|chán|buồn|áp lực|sai lầm|flop|lẹt đẹt|stress|thất bại/.test(combined)) mood = 'stressed';
  else if (/tại sao|bất ngờ|sự thật|cẩn thận|đừng|cảnh báo|\?|!/.test(combined)) mood = 'surprised';
  else if (/triệu|tỷ|thành công|tuyệt|vui|bứt phá|celebrat|chúc mừng/.test(combined)) mood = 'celebrate';

  const isMalePrimary = scene?.voiceRole === 'male' || (scene?.voiceRole !== 'female' && sceneIdx % 2 === 1);

  // 3. Match everyday real-life objects directly to words in this scene
  const propRules: Array<[RegExp, EverydayProp]> = [
    [/cà phê|cafe|coffee|bạc xỉu|trà|uống|ly|cốc/, 'coffee'],
    [/điện thoại|smartphone|phone|reels|tiktok|shorts|lướt|app|màn hình/, 'smartphone'],
    [/laptop|máy tính|computer|ai\b|viết|code|gõ|công nghệ|tự động/, 'laptop'],
    [/tiền|triệu|tỷ|lương|thu nhập|giá|giàu|lợi nhuận|doanh thu|money|coin|%/, 'money'],
    [/xe|ô tô|xe máy|car|scooter|chạy|đường|đi làm/, 'car-bike'],
    [/ăn|phở|cơm|bánh|nấu|bếp|food|ngon|món/, 'food'],
    [/giây|phút|giờ|nhanh|chậm|thời gian|clock|timer|kịp|\d+s\b/, 'clock'],
    [/nhà|phòng|chung cư|house|home|phòng trọ/, 'house'],
    [/mua|bán|shop|hàng|đơn|quà|túi|giao hàng|package/, 'bag-box'],
    [/sách|học|đọc|kiến thức|công thức|bí quyết|book|study|bài học/, 'book'],
    [/quay|chụp|micro|mic|camera|podcast|livestream|studio|giọng/, 'camera-mic'],
    [/yêu|thích|tim|follow|bình luận|chia sẻ|giữ chân|lưu|heart|khán giả/, 'heart-like'],
    [/tăng|bùng nổ|triệu view|xu hướng|rocket|biểu đồ|thành công|viral/, 'rocket-chart'],
    [/sai lầm|lỗi|flop|tránh|cảnh báo|cấm|đừng|nguy|thất bại|cảnh/, 'warning-alert'],
    [/sáng|nắng|trời|ngày mới|sun|năng lượng|ấm áp/, 'sun-weather'],
    [/ý tưởng|mẹo|sáng tạo|cách|giải pháp|tư duy|idea|lightbulb/, 'lightbulb-idea'],
    [/cây|hoa|xanh|thiên nhiên|công viên|plant|tree|lá/, 'tree-plant']
  ];

  const props: EverydayProp[] = [];
  for (const [rx, prop] of propRules) {
    if (rx.test(combined) && !props.includes(prop)) {
      props.push(prop);
      if (props.length >= 3) break;
    }
  }
  const defaultsBySetting: Record<SceneSetting, EverydayProp[]> = {
    cafe: ['coffee', 'smartphone', 'sun-weather'],
    'city-street': ['car-bike', 'house', 'clock'],
    'office-desk': ['laptop', 'coffee', 'lightbulb-idea'],
    'home-kitchen': ['house', 'food', 'heart-like'],
    'nature-park': ['tree-plant', 'sun-weather', 'book'],
    'shop-market': ['bag-box', 'money', 'smartphone'],
    'studio-stage': ['camera-mic', 'smartphone', 'rocket-chart']
  };
  for (const fallback of defaultsBySetting[setting]) {
    if (props.length >= 3) break;
    if (!props.includes(fallback)) props.push(fallback);
  }

  const statMatch = raw.match(/(\d+(?:[.,]\d+)?\s*(?:%|giây|s\b|phút|giờ|bước|mẫu|triệu|tỷ|k\b|x\b))/i);
  const shortPhrase = raw.split(/\s+/).slice(0, 5).join(' ') + (raw.split(/\s+/).length > 5 ? '…' : '');

  return {
    setting,
    mood,
    isMalePrimary,
    props,
    calloutText: statMatch ? statMatch[1] : shortPhrase,
    statText: statMatch ? statMatch[1] : null
  };
}

function drawLifeBackdrop(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  setting: SceneSetting,
  t: number,
  palette: { bg1: string; bg2: string; accent: string; accent2: string },
  isLight: boolean
): void {
  const skyThemes: Record<SceneSetting, [string, string]> = {
    cafe: ['#2e1d16', '#4a2c1d'],
    'city-street': ['#0f172a', '#312e81'],
    'office-desk': ['#131826', '#1e293b'],
    'home-kitchen': ['#2b1d19', '#452c22'],
    'nature-park': ['#0ea5e9', '#38bdf8'],
    'shop-market': ['#1f1638', '#4c1d95'],
    'studio-stage': [palette.bg1, palette.bg2]
  };
  const [c1, c2] = isLight && setting === 'studio-stage' ? ['#e0e7ff', '#fef3c7'] : skyThemes[setting];
  const bg = ctx.createLinearGradient(0, 0, 0, H * 0.78);
  bg.addColorStop(0, c1);
  bg.addColorStop(1, c2);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H * 0.8);

  const floorY = H * 0.64;

  if (setting === 'nature-park') {
    // Rotating warm sun + clouds + rolling hills
    const sunX = W * 0.8;
    const sunY = H * 0.17;
    ctx.save();
    ctx.translate(sunX, sunY);
    ctx.rotate(t * 0.2);
    ctx.fillStyle = 'rgba(250, 204, 21, 0.24)';
    ctx.beginPath();
    ctx.arc(0, 0, W * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(0, 0, W * 0.085, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Soft drifting clouds
    for (let i = 0; i < 2; i++) {
      const cx = ((t * 18 + i * W * 0.55) % (W + 140)) - 70;
      const cy = H * (0.14 + i * 0.09);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.arc(cx, cy, 22, 0, Math.PI * 2);
      ctx.arc(cx + 22, cy - 8, 26, 0, Math.PI * 2);
      ctx.arc(cx + 46, cy, 20, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hills
    ctx.fillStyle = '#15803d';
    ctx.beginPath();
    ctx.ellipse(W * 0.28, floorY + 30, W * 0.5, H * 0.15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.ellipse(W * 0.75, floorY + 45, W * 0.55, H * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (setting === 'city-street') {
    // Twinkling stars + layered buildings + road
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    for (let i = 0; i < 12; i++) {
      const sx = ((i * 97) % W);
      const sy = H * (0.06 + ((i * 37) % 24) * 0.01);
      ctx.beginPath();
      ctx.arc(sx, sy, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    const bWidths = [0.16, 0.14, 0.18, 0.15, 0.17, 0.2];
    const bHeights = [0.28, 0.36, 0.24, 0.4, 0.3, 0.26];
    let bx = 0;
    bWidths.forEach((bwR, idx) => {
      const bw = bwR * W;
      const bh = bHeights[idx] * H;
      ctx.fillStyle = idx % 2 === 0 ? '#1e293b' : '#0f172a';
      ctx.fillRect(bx, floorY - bh, bw - 3, bh + 12);
      // Lit windows
      ctx.fillStyle = 'rgba(253, 224, 71, 0.72)';
      for (let wy = floorY - bh + 14; wy < floorY - 24; wy += 24) {
        for (let wx = bx + 10; wx < bx + bw - 16; wx += 18) {
          if ((wx + wy + idx) % 3 !== 0) ctx.fillRect(wx, wy, 9, 12);
        }
      }
      bx += bw;
    });
    // Street asphalt & dashed lane line
    ctx.fillStyle = '#18181b';
    ctx.fillRect(0, floorY, W, H * 0.22);
    ctx.fillStyle = '#facc15';
    const laneOffset = (t * 45) % 48;
    for (let lx = -laneOffset; lx < W; lx += 48) {
      ctx.fillRect(lx, floorY + 26, 26, 4);
    }
  } else if (setting === 'cafe' || setting === 'home-kitchen') {
    // Cozy warm interior with sunny window + hanging pendant lamps
    const winW = W * 0.38;
    const winH = H * 0.24;
    const winX = W * 0.56;
    const winY = H * 0.13;
    const skyG = ctx.createLinearGradient(winX, winY, winX, winY + winH);
    skyG.addColorStop(0, '#7dd3fc');
    skyG.addColorStop(1, '#fef08a');
    ctx.fillStyle = skyG;
    rrect(ctx, winX, winY, winW, winH, 16);
    ctx.fill();
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 6;
    ctx.stroke();
    // Window crossbars
    ctx.beginPath();
    ctx.moveTo(winX + winW / 2, winY);
    ctx.lineTo(winX + winW / 2, winY + winH);
    ctx.moveTo(winX, winY + winH / 2);
    ctx.lineTo(winX + winW, winY + winH / 2);
    ctx.stroke();

    // Hanging pendant lamp
    const sway = Math.sin(t * 1.8) * 5;
    ctx.strokeStyle = '#a16207';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(W * 0.24, 0);
    ctx.lineTo(W * 0.24 + sway, H * 0.16);
    ctx.stroke();
    const glow = ctx.createRadialGradient(W * 0.24 + sway, H * 0.19, 4, W * 0.24 + sway, H * 0.25, W * 0.28);
    glow.addColorStop(0, 'rgba(253, 224, 71, 0.45)');
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H * 0.5);
    ctx.fillStyle = '#d97706';
    ctx.beginPath();
    ctx.moveTo(W * 0.24 + sway - 24, H * 0.18);
    ctx.lineTo(W * 0.24 + sway + 24, H * 0.18);
    ctx.lineTo(W * 0.24 + sway + 12, H * 0.14);
    ctx.lineTo(W * 0.24 + sway - 12, H * 0.14);
    ctx.closePath();
    ctx.fill();

    // Warm wooden floor/table horizon
    ctx.fillStyle = setting === 'cafe' ? '#451a03' : '#3f2318';
    ctx.fillRect(0, floorY, W, H * 0.24);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(0, floorY, W, 4);
  } else if (setting === 'shop-market') {
    // Festive boutique awning stripes at top + warm shop wall
    const stripeW = W / 8;
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#f43f5e' : '#fff1f2';
      ctx.beginPath();
      ctx.moveTo(i * stripeW, 0);
      ctx.lineTo((i + 1) * stripeW, 0);
      ctx.lineTo((i + 1) * stripeW, 48);
      ctx.arc(i * stripeW + stripeW / 2, 48, stripeW / 2, 0, Math.PI, false);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#2e1065';
    ctx.fillRect(0, floorY, W, H * 0.22);
  } else {
    // Office-desk / Studio-stage: Large modern studio window + ring-light halo + clean desk horizon
    const glow = ctx.createRadialGradient(W * 0.36, H * 0.35, 10, W * 0.36, H * 0.35, W * 0.45);
    glow.addColorStop(0, `${palette.accent}55`);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H * 0.72);

    // Wall shelf + framed picture in background
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    rrect(ctx, W * 0.62, H * 0.16, W * 0.28, 8, 4);
    ctx.fill();
    rrect(ctx, W * 0.66, H * 0.08, W * 0.18, H * 0.075, 6);
    ctx.strokeStyle = `${palette.accent2}88`;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Desk/floor surface
    ctx.fillStyle = isLight ? 'rgba(24,24,27,0.1)' : 'rgba(15, 23, 42, 0.9)';
    ctx.fillRect(0, floorY, W, H * 0.24);
    ctx.fillStyle = `${palette.accent}66`;
    ctx.fillRect(0, floorY, W, 3);
  }
}

function drawPersonCharacter(params: {
  ctx: CanvasRenderingContext2D;
  x: number;
  y: number;
  scale: number;
  isMale: boolean;
  mood: CharacterMood;
  t: number;
  talkingIntensity: number;
  shirtColor: string;
  hairColor: string;
  flipX?: boolean;
}): void {
  const { ctx, x, y, scale, isMale, mood, t, talkingIntensity, shirtColor, hairColor, flipX } = params;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(flipX ? -scale : scale, scale);

  const bob = Math.sin(t * 4.2) * (mood === 'celebrate' ? 6 : 2.5);
  ctx.translate(0, bob);

  // Cute illustrated Cat mascot option (for Chuyện Gì Cũng Kể vibes)
  if (mood === 'cat') {
    // Yellow hoodie torso
    ctx.fillStyle = '#facc15';
    rrect(ctx, -46, 22, 92, 90, 28);
    ctx.fill();
    // Cat ears
    ctx.fillStyle = '#f97316';
    ctx.beginPath();
    ctx.moveTo(-36, -34);
    ctx.lineTo(-48, -74);
    ctx.lineTo(-10, -50);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(36, -34);
    ctx.lineTo(48, -74);
    ctx.lineTo(10, -50);
    ctx.closePath();
    ctx.fill();
    // Head
    ctx.beginPath();
    ctx.arc(0, -18, 44, 0, Math.PI * 2);
    ctx.fill();
    // Cool black sunglasses
    ctx.fillStyle = '#09090b';
    rrect(ctx, -34, -32, 30, 18, 6);
    ctx.fill();
    rrect(ctx, 4, -32, 30, 18, 6);
    ctx.fill();
    ctx.fillRect(-4, -26, 8, 4);
    // Talking mouth
    ctx.fillStyle = '#7c2d12';
    const open = 3 + talkingIntensity * 8;
    ctx.beginPath();
    ctx.ellipse(0, 4, 9, open, 0, 0, Math.PI * 2);
    ctx.fill();
    // Waving paw
    ctx.save();
    ctx.translate(46, 36);
    ctx.rotate(-0.6 + Math.sin(t * 7) * 0.25);
    ctx.fillStyle = '#f97316';
    rrect(ctx, -10, -42, 20, 46, 10);
    ctx.fill();
    ctx.restore();
    ctx.restore();
    return;
  }

  // Torso / Hoodie or Shirt
  ctx.fillStyle = shirtColor;
  rrect(ctx, -42, 24, 84, 86, 26);
  ctx.fill();
  // Collar detail
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.beginPath();
  ctx.arc(0, 24, 18, 0, Math.PI);
  ctx.fill();

  // Left arm (resting or raised in celebration)
  ctx.save();
  ctx.translate(-42, 38);
  ctx.rotate(mood === 'celebrate' ? -2.2 + Math.sin(t * 6) * 0.2 : mood === 'stressed' ? 0.35 : 0.25 + Math.sin(t * 3) * 0.08);
  ctx.fillStyle = shirtColor;
  rrect(ctx, -9, 0, 18, 48, 9);
  ctx.fill();
  ctx.fillStyle = '#fdba74';
  ctx.beginPath();
  ctx.arc(0, 50, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Right arm (actively gesturing towards props)
  ctx.save();
  ctx.translate(42, 38);
  const armAngle =
    mood === 'celebrate'
      ? -2.3 - Math.sin(t * 6) * 0.2
      : mood === 'stressed'
        ? -0.4
        : -0.95 + Math.sin(t * 4.5) * 0.18;
  ctx.rotate(armAngle);
  ctx.fillStyle = shirtColor;
  rrect(ctx, -9, 0, 18, 52, 9);
  ctx.fill();
  ctx.fillStyle = '#fdba74';
  ctx.beginPath();
  ctx.arc(0, 54, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Neck + Head
  ctx.fillStyle = '#fb923c';
  ctx.fillRect(-10, 6, 20, 22);

  // Long hair back layer for female character
  if (!isMale) {
    ctx.fillStyle = hairColor;
    rrect(ctx, -40, -56, 80, 74, 34);
    ctx.fill();
  }

  // Face skin
  ctx.fillStyle = '#fed7aa';
  ctx.beginPath();
  ctx.arc(0, -20, 36, 0, Math.PI * 2);
  ctx.fill();

  // Rosy cheeks
  ctx.fillStyle = 'rgba(244, 63, 94, 0.25)';
  ctx.beginPath();
  ctx.arc(-20, -10, 7, 0, Math.PI * 2);
  ctx.arc(20, -10, 7, 0, Math.PI * 2);
  ctx.fill();

  // Hair front crown
  ctx.fillStyle = hairColor;
  ctx.beginPath();
  ctx.arc(0, -26, 37, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(-12, -46, 22, 12, -0.25, 0, Math.PI * 2);
  ctx.ellipse(14, -44, 18, 11, 0.25, 0, Math.PI * 2);
  ctx.fill();

  // Eyes (periodic natural blink)
  const blink = (t * 0.7) % 4.2 > 4.05;
  ctx.fillStyle = '#18181b';
  if (blink) {
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#18181b';
    ctx.beginPath();
    ctx.moveTo(-19, -22);
    ctx.lineTo(-9, -22);
    ctx.moveTo(9, -22);
    ctx.lineTo(19, -22);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(-14, -22, 4.5, 0, Math.PI * 2);
    ctx.arc(14, -22, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(-12.5, -23.5, 1.6, 0, Math.PI * 2);
    ctx.arc(15.5, -23.5, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Expressive eyebrows
  ctx.strokeStyle = hairColor;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (mood === 'stressed') {
    ctx.moveTo(-21, -34);
    ctx.lineTo(-8, -30);
    ctx.moveTo(21, -34);
    ctx.lineTo(8, -30);
  } else if (mood === 'surprised') {
    ctx.moveTo(-21, -36);
    ctx.lineTo(-8, -38);
    ctx.moveTo(8, -38);
    ctx.lineTo(21, -36);
  } else {
    ctx.moveTo(-20, -32);
    ctx.lineTo(-8, -33);
    ctx.moveTo(8, -33);
    ctx.lineTo(20, -32);
  }
  ctx.stroke();

  // Animated talking mouth driven by speech activity
  ctx.fillStyle = '#9f1239';
  if (mood === 'stressed' && talkingIntensity < 0.2) {
    ctx.strokeStyle = '#9f1239';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 4, 8, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
  } else {
    const mouthOpen = 2.5 + talkingIntensity * 8.5;
    ctx.beginPath();
    ctx.ellipse(0, -4, 8.5, mouthOpen, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Sweat drop when stressed
  if (mood === 'stressed') {
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(32, -38);
    ctx.quadraticCurveTo(38, -26, 32, -22);
    ctx.quadraticCurveTo(26, -26, 32, -38);
    ctx.fill();
  }

  ctx.restore();
}

function drawEverydayProp(
  ctx: CanvasRenderingContext2D,
  prop: EverydayProp,
  x: number,
  y: number,
  size: number,
  t: number,
  popScale: number
): void {
  if (popScale <= 0.05) return;
  ctx.save();
  ctx.translate(x, y + Math.sin(t * 3 + x * 0.01) * 5);
  ctx.scale(popScale, popScale);
  const s = size;

  switch (prop) {
    case 'coffee': {
      // Steaming ceramic mug + rising steam
      ctx.strokeStyle = 'rgba(255,255,255,0.65)';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        const wx = i * 10 + Math.sin(t * 4 + i) * 3;
        ctx.moveTo(wx, -s * 0.42);
        ctx.quadraticCurveTo(wx + 5, -s * 0.62, wx - 2, -s * 0.8);
        ctx.stroke();
      }
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(s * 0.34, 0, s * 0.18, -Math.PI / 2, Math.PI / 2);
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      rrect(ctx, -s * 0.35, -s * 0.28, s * 0.7, s * 0.62, 12);
      ctx.fill();
      ctx.fillStyle = '#78350f';
      rrect(ctx, -s * 0.28, -s * 0.24, s * 0.56, s * 0.14, 6);
      ctx.fill();
      break;
    }
    case 'smartphone': {
      ctx.fillStyle = '#0f172a';
      rrect(ctx, -s * 0.3, -s * 0.52, s * 0.6, s * 1.04, 14);
      ctx.fill();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3;
      ctx.stroke();
      const g = ctx.createLinearGradient(0, -s * 0.4, 0, s * 0.4);
      g.addColorStop(0, '#6366f1');
      g.addColorStop(1, '#f97316');
      ctx.fillStyle = g;
      rrect(ctx, -s * 0.23, -s * 0.42, s * 0.46, s * 0.84, 8);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(-6, -10);
      ctx.lineTo(12, 0);
      ctx.lineTo(-6, 10);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'laptop': {
      ctx.fillStyle = '#1e293b';
      rrect(ctx, -s * 0.48, -s * 0.38, s * 0.96, s * 0.6, 8);
      ctx.fill();
      ctx.fillStyle = '#38bdf8';
      rrect(ctx, -s * 0.42, -s * 0.32, s * 0.84, s * 0.48, 4);
      ctx.fill();
      // Code/content bars on screen
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-s * 0.34, -s * 0.22, s * 0.45, 5);
      ctx.fillRect(-s * 0.34, -s * 0.08, s * 0.62, 5);
      ctx.fillRect(-s * 0.34, s * 0.06, s * 0.36, 5);
      // Base keyboard deck
      ctx.fillStyle = '#94a3b8';
      rrect(ctx, -s * 0.56, s * 0.22, s * 1.12, s * 0.14, 4);
      ctx.fill();
      break;
    }
    case 'money': {
      // Crisp banknote + gold coin
      ctx.save();
      ctx.rotate(-0.12);
      ctx.fillStyle = '#10b981';
      rrect(ctx, -s * 0.5, -s * 0.26, s, s * 0.52, 8);
      ctx.fill();
      ctx.strokeStyle = '#6ee7b7';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 ${Math.round(s * 0.32)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('$', 0, 1);
      ctx.restore();
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(s * 0.34, s * 0.22, s * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ca8a04';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      break;
    }
    case 'car-bike': {
      // Sleek city car silhouette
      ctx.fillStyle = '#ef4444';
      rrect(ctx, -s * 0.55, -s * 0.06, s * 1.1, s * 0.36, 10);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-s * 0.36, -s * 0.06);
      ctx.lineTo(-s * 0.2, -s * 0.34);
      ctx.lineTo(s * 0.22, -s * 0.34);
      ctx.lineTo(s * 0.38, -s * 0.06);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#bae6fd';
      ctx.beginPath();
      ctx.moveTo(-s * 0.28, -s * 0.08);
      ctx.lineTo(-s * 0.16, -s * 0.27);
      ctx.lineTo(s * 0.16, -s * 0.27);
      ctx.lineTo(s * 0.28, -s * 0.08);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#18181b';
      ctx.beginPath();
      ctx.arc(-s * 0.32, s * 0.3, s * 0.14, 0, Math.PI * 2);
      ctx.arc(s * 0.32, s * 0.3, s * 0.14, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'food': {
      // Warm steaming noodle/rice bowl + chopsticks
      ctx.strokeStyle = '#fcd34d';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-s * 0.1, -s * 0.05);
      ctx.lineTo(s * 0.45, -s * 0.46);
      ctx.moveTo(s * 0.05, -s * 0.02);
      ctx.lineTo(s * 0.5, -s * 0.34);
      ctx.stroke();
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.arc(0, s * 0.02, s * 0.45, 0, Math.PI);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.ellipse(0, s * 0.02, s * 0.45, s * 0.14, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'clock': {
      const r = s * 0.42;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 5;
      ctx.stroke();
      const ang = -Math.PI / 2 + t * 3.4;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(ang) * r * 0.65, Math.sin(ang) * r * 0.65);
      ctx.stroke();
      break;
    }
    case 'house': {
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(-s * 0.38, -s * 0.08, s * 0.76, s * 0.52);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(-s * 0.48, -s * 0.05);
      ctx.lineTo(0, -s * 0.48);
      ctx.lineTo(s * 0.48, -s * 0.05);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#92400e';
      rrect(ctx, -s * 0.1, s * 0.12, s * 0.2, s * 0.32, 4);
      ctx.fill();
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(-s * 0.3, s * 0.04, s * 0.15, s * 0.15);
      ctx.fillRect(s * 0.15, s * 0.04, s * 0.15, s * 0.15);
      break;
    }
    case 'bag-box': {
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, -s * 0.28, s * 0.18, Math.PI, 0);
      ctx.stroke();
      ctx.fillStyle = '#ec4899';
      rrect(ctx, -s * 0.36, -s * 0.26, s * 0.72, s * 0.68, 10);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 ${Math.round(s * 0.26)}px "Be Vietnam Pro", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('SALE', 0, s * 0.08);
      break;
    }
    case 'book': {
      ctx.fillStyle = '#6366f1';
      rrect(ctx, -s * 0.45, -s * 0.32, s * 0.44, s * 0.64, 6);
      ctx.fill();
      ctx.fillStyle = '#4f46e5';
      rrect(ctx, s * 0.01, -s * 0.32, s * 0.44, s * 0.64, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      rrect(ctx, -s * 0.39, -s * 0.26, s * 0.36, s * 0.52, 3);
      ctx.fill();
      rrect(ctx, s * 0.05, -s * 0.26, s * 0.36, s * 0.52, 3);
      ctx.fill();
      break;
    }
    case 'camera-mic': {
      ctx.fillStyle = '#18181b';
      rrect(ctx, -s * 0.2, -s * 0.42, s * 0.4, s * 0.56, 20);
      ctx.fill();
      ctx.strokeStyle = '#a855f7';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, s * 0.04, s * 0.3, 0, Math.PI);
      ctx.stroke();
      ctx.fillRect(-3, s * 0.34, 6, s * 0.16);
      ctx.fillRect(-s * 0.2, s * 0.48, s * 0.4, 5);
      break;
    }
    case 'heart-like': {
      const beat = 1 + 0.08 * Math.sin(t * 6);
      ctx.scale(beat, beat);
      ctx.fillStyle = '#f43f5e';
      ctx.beginPath();
      ctx.moveTo(0, s * 0.38);
      ctx.bezierCurveTo(-s * 0.6, s * 0.05, -s * 0.5, -s * 0.48, 0, -s * 0.16);
      ctx.bezierCurveTo(s * 0.5, -s * 0.48, s * 0.6, s * 0.05, 0, s * 0.38);
      ctx.fill();
      break;
    }
    case 'rocket-chart': {
      // Flame
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(-10, s * 0.3);
      ctx.lineTo(0, s * 0.56 + Math.sin(t * 16) * 6);
      ctx.lineTo(10, s * 0.3);
      ctx.closePath();
      ctx.fill();
      // Rocket body
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.ellipse(0, 0, s * 0.22, s * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6366f1';
      ctx.beginPath();
      ctx.arc(0, -s * 0.08, s * 0.1, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'warning-alert': {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.44);
      ctx.lineTo(s * 0.44, s * 0.36);
      ctx.lineTo(-s * 0.44, s * 0.36);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-4, -s * 0.18, 8, s * 0.3);
      ctx.beginPath();
      ctx.arc(0, s * 0.22, 4.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'sun-weather': {
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.32, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'tree-plant': {
      ctx.fillStyle = '#92400e';
      ctx.fillRect(-6, s * 0.08, 12, s * 0.38);
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(0, -s * 0.1, s * 0.32, 0, Math.PI * 2);
      ctx.arc(-s * 0.18, s * 0.04, s * 0.22, 0, Math.PI * 2);
      ctx.arc(s * 0.18, s * 0.04, s * 0.22, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    default: {
      // Glowing Lightbulb Idea
      ctx.fillStyle = 'rgba(250, 204, 21, 0.3)';
      ctx.beginPath();
      ctx.arc(0, -s * 0.08, s * 0.46, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(0, -s * 0.1, s * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#64748b';
      rrect(ctx, -s * 0.14, s * 0.2, s * 0.28, s * 0.18, 4);
      ctx.fill();
      break;
    }
  }

  ctx.restore();
}

function drawAmbianceParticles(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  ambiance: AiSceneArtwork['ambiance'],
  t: number
): void {
  if (!ambiance || ambiance === 'none') return;
  ctx.save();
  if (ambiance === 'rain') {
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.45)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 24; i++) {
      const rx = ((i * 67 + t * 140) % (W + 40)) - 20;
      const ry = ((i * 89 + t * 520) % (H * 0.82));
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 6, ry + 18);
      ctx.stroke();
    }
  } else if (ambiance === 'speed') {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 12; i++) {
      const lx = ((i * 113 - t * 420) % W + W) % W;
      const ly = H * (0.08 + ((i * 19) % 68) * 0.01);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 46, ly);
      ctx.stroke();
    }
  } else if (ambiance === 'sparkles' || ambiance === 'snow') {
    for (let i = 0; i < 18; i++) {
      const px = ((i * 73 + Math.sin(t + i) * 18) % W + W) % W;
      const py =
        ambiance === 'snow'
          ? ((i * 59 + t * 48) % (H * 0.8))
          : H * (0.08 + ((i * 29) % 66) * 0.01) + Math.cos(t * 2 + i) * 8;
      ctx.fillStyle = ambiance === 'snow' ? 'rgba(255,255,255,0.75)' : `rgba(253, 224, 71, ${0.35 + 0.5 * Math.abs(Math.sin(t * 3 + i))})`;
      ctx.beginPath();
      ctx.arc(px, py, ambiance === 'snow' ? 3 : 2 + (i % 3), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (ambiance === 'hearts' || ambiance === 'leaves') {
    ctx.font = '18px "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const icon = ambiance === 'hearts' ? '❤️' : '🍃';
    for (let i = 0; i < 8; i++) {
      const px = ((i * 109 + Math.sin(t * 1.6 + i) * 20) % W + W) % W;
      const py =
        ambiance === 'hearts'
          ? H * 0.78 - ((i * 77 + t * 42) % (H * 0.65))
          : ((i * 77 + t * 48) % (H * 0.75));
      ctx.globalAlpha = 0.75;
      ctx.fillText(icon, px, py);
    }
  }
  ctx.restore();
}

function resolveElementKind(el: SceneArtworkElement): SceneArtworkElement['kind'] | null {
  const rawKind = String(el.kind ?? (el as unknown as { type?: string }).type ?? '')
    .trim()
    .toLowerCase();
  const map: Record<string, SceneArtworkElement['kind']> = {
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
    text: 'badge'
  };
  return map[rawKind] || null;
}

function resolveElementText(el: SceneArtworkElement): string {
  const anyEl = el as unknown as { text?: string; emoji?: string; icon?: string; label?: string; content?: string };
  return String(anyEl.text ?? anyEl.emoji ?? anyEl.icon ?? anyEl.label ?? anyEl.content ?? '').trim();
}

function renderAiSceneArtwork(params: {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
  artwork: AiSceneArtwork;
  scene: SceneItem | undefined;
  sceneIdx: number;
  totalScenes: number;
  t: number;
  spokenProgress: number;
  palette: { bg1: string; bg2: string; accent: string; accent2: string; text: string; cardBg: string };
}): void {
  const { ctx, W, H, artwork, scene, sceneIdx, totalScenes, t, spokenProgress, palette } = params;

  // 1. Custom AI backdrop gradient + ambient radial glow
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, artwork.bgTop || '#0f172a');
  grad.addColorStop(1, artwork.bgBottom || '#1e1b4b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  if (artwork.glow) {
    const g = ctx.createRadialGradient(W * 0.5, H * 0.35, 10, W * 0.5, H * 0.35, W * 0.72);
    g.addColorStop(0, `${artwork.glow}55`);
    g.addColorStop(1, 'transparent');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  drawAmbianceParticles(ctx, W, H, artwork.ambiance, t);

  const isSpeaking = spokenProgress > 0.02 && spokenProgress < 0.97;
  const talkingIntensity = isSpeaking ? 0.35 + 0.65 * Math.abs(Math.sin(t * 15)) : 0.12;

  // 2. Render every AI-composed element in exact layer order
  const pxX = (v = 50) => (Math.max(-10, Math.min(110, v)) / 100) * W;
  const pxY = (v = 50) => (Math.max(-10, Math.min(110, v)) / 100) * H;
  let renderedForegroundCount = 0;

  for (let idx = 0; idx < artwork.elements.length; idx++) {
    const el: SceneArtworkElement = artwork.elements[idx];
    const kind = resolveElementKind(el);
    if (!kind) continue;
    const textVal = resolveElementText(el);

    const revealAt = Math.max(0, Math.min(0.85, el.revealAt ?? 0));
    const revealDelta = (spokenProgress - revealAt) / 0.18;
    // Always keep stage visible at t=0 (minPop >= 0.78) while still popping dynamically as speech advances
    const pop =
      revealAt <= 0.05
        ? 1
        : spokenProgress < 0.01
          ? 0.9
          : easeOutBack(Math.max(0.68, Math.min(1, revealDelta + 0.68)));

    let dx = 0;
    let dy = 0;
    let sc = pop * (el.scale ?? 1);
    let rot = (el.rotate ?? 0) * (Math.PI / 180);

    switch (el.anim) {
      case 'bob':
        dy = Math.sin(t * 3.8 + idx) * 6;
        break;
      case 'float':
        dy = Math.sin(t * 2.2 + idx) * 8;
        dx = Math.cos(t * 1.7 + idx) * 5;
        break;
      case 'pulse':
        sc *= 1 + 0.06 * Math.sin(t * 4.5 + idx);
        break;
      case 'sway':
        rot += Math.sin(t * 2.6 + idx) * 0.1;
        break;
      case 'spin':
        rot += t * 1.5;
        break;
      case 'slideLeft':
        dx = (1 - Math.min(1, pop)) * 50;
        break;
      case 'slideRight':
        dx = -(1 - Math.min(1, pop)) * 50;
        break;
      case 'rise':
        dy = (1 - Math.min(1, pop)) * 40;
        break;
      default:
        break;
    }

    ctx.save();
    ctx.globalAlpha = Math.max(0.15, Math.min(1, (el.opacity ?? 1) * Math.min(1, pop + 0.2)));

    if (kind === 'polygon' && Array.isArray(el.points) && el.points.length >= 3) {
      ctx.fillStyle = el.color || '#334155';
      ctx.beginPath();
      el.points.forEach(([px, py], pi) => {
        if (pi === 0) ctx.moveTo(pxX(px) + dx, pxY(py) + dy);
        else ctx.lineTo(pxX(px) + dx, pxY(py) + dy);
      });
      ctx.closePath();
      ctx.fill();
      renderedForegroundCount++;
      ctx.restore();
      continue;
    }

    if (kind === 'line') {
      const pts = el.points;
      ctx.strokeStyle = el.color || '#94a3b8';
      ctx.lineWidth = el.strokeWidth ?? 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (pts && pts.length >= 2) {
        ctx.moveTo(pxX(pts[0][0]) + dx, pxY(pts[0][1]) + dy);
        for (let pi = 1; pi < pts.length; pi++) ctx.lineTo(pxX(pts[pi][0]) + dx, pxY(pts[pi][1]) + dy);
      } else {
        ctx.moveTo(pxX(el.x ?? 10) + dx, pxY(el.y ?? 50) + dy);
        ctx.lineTo(pxX(el.x2 ?? 90) + dx, pxY(el.y2 ?? 50) + dy);
      }
      ctx.stroke();
      ctx.restore();
      continue;
    }

    const cx = pxX(el.x ?? 50) + dx;
    const cy = pxY(el.y ?? 50) + dy;
    ctx.translate(cx, cy);
    if (rot !== 0) ctx.rotate(rot);

    if (kind === 'glow') {
      const rad = Math.max(12, ((el.r ?? 30) / 100) * Math.min(W, H) * sc);
      const rg = ctx.createRadialGradient(0, 0, 2, 0, 0, rad);
      rg.addColorStop(0, el.color || '#6366f1');
      rg.addColorStop(1, 'transparent');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(0, 0, rad, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'circle') {
      const rad = Math.max(4, ((el.r ?? 12) / 100) * Math.min(W, H) * sc);
      ctx.fillStyle = el.color || '#facc15';
      ctx.beginPath();
      ctx.arc(0, 0, rad, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'ellipse') {
      const rx = Math.max(4, ((el.rx ?? el.w ?? 16) / 100) * W * sc);
      const ry = Math.max(4, ((el.ry ?? el.h ?? 10) / 100) * H * sc);
      ctx.fillStyle = el.color || '#38bdf8';
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'rect' || kind === 'roundedRect') {
      const bw = ((el.w ?? 30) / 100) * W * sc;
      const bh = ((el.h ?? 16) / 100) * H * sc;
      // If AI mistakenly used top-left anchor on huge backdrop rects (e.g. x=10, w=80), center them cleanly
      const anchorShiftX = (el.x ?? 50) <= 20 && (el.w ?? 30) >= 60 ? W * 0.5 - cx : 0;
      const anchorShiftY = (el.y ?? 50) <= 20 && (el.h ?? 16) >= 45 ? H * 0.44 - cy : 0;
      ctx.translate(anchorShiftX, anchorShiftY);
      ctx.fillStyle = el.color || '#1e293b';
      if (kind === 'roundedRect') {
        rrect(ctx, -bw / 2, -bh / 2, bw, bh, el.r ?? 14);
        ctx.fill();
      } else {
        ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
      }
    } else if (kind === 'character') {
      const mappedMood: CharacterMood =
        el.mood === 'happy' || el.mood === 'celebrate'
          ? 'celebrate'
          : el.mood === 'stressed'
            ? 'stressed'
            : el.mood === 'surprised'
              ? 'surprised'
              : 'confident';
      const charScale = (Math.min(W, H) / 460) * Math.max(0.75, Math.min(1.4, sc));
      // Soft stage shadow beneath character
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.ellipse(0, 108 * charScale, 52 * charScale, 14 * charScale, 0, 0, Math.PI * 2);
      ctx.fill();
      drawPersonCharacter({
        ctx,
        x: 0,
        y: 0,
        scale: charScale,
        isMale: Boolean(el.isMale),
        mood: mappedMood,
        t: t + idx * 0.4,
        talkingIntensity: talkingIntensity * (el.pose === 'pointing' || el.mood === 'happy' ? 1 : 0.75),
        shirtColor: el.shirtColor || el.color || palette.accent,
        hairColor: el.hairColor || '#18181b'
      });
      renderedForegroundCount++;
    } else if (kind === 'symbol' && textVal) {
      const fontPx = Math.round(Math.min(W, H) * 0.115 * Math.max(0.85, Math.min(2.6, sc)));
      // Subtle luminous glass orb behind icon so it pops against dark/bright backgrounds
      const haloR = fontPx * 0.72;
      const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, haloR);
      halo.addColorStop(0, 'rgba(255,255,255,0.20)');
      halo.addColorStop(1, 'transparent');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `${fontPx}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 16;
      ctx.fillText(textVal, 0, 0);
      renderedForegroundCount++;
    } else if (kind === 'badge' && textVal) {
      ctx.scale(Math.max(0.75, sc), Math.max(0.75, sc));
      ctx.font = `800 ${Math.round(Math.max(13, W * 0.036))}px "Be Vietnam Pro", sans-serif`;
      const bw = Math.min(W * 0.78, ctx.measureText(textVal).width + 28);
      ctx.fillStyle = el.color || 'rgba(255,255,255,0.96)';
      rrect(ctx, -bw / 2, -20, bw, 40, 14);
      ctx.fill();
      ctx.fillStyle = el.color2 || '#09090b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(textVal, 0, 1);
      renderedForegroundCount++;
    }

    ctx.restore();
  }

  // Safety net: if AI returned empty/unrecognized foreground items, blend local illustrated cast & props
  if (renderedForegroundCount === 0) {
    const plan = analyzeIllustratedScene(scene, sceneIdx, totalScenes);
    const charScale = Math.min(W, H) / 480;
    drawPersonCharacter({
      ctx,
      x: W * 0.34,
      y: H * 0.5,
      scale: charScale * 1.1,
      isMale: plan.isMalePrimary,
      mood: plan.mood,
      t,
      talkingIntensity,
      shirtColor: palette.accent,
      hairColor: '#18181b'
    });
    plan.props.slice(0, 3).forEach((prop, pIdx) => {
      drawEverydayProp(ctx, prop, W * (0.68 + (pIdx % 2) * 0.08), H * (0.28 + pIdx * 0.14), Math.min(W, H) * 0.14, t + pIdx, 1);
    });
  }
}

/**
 * Full-canvas illustrated storytelling engine:
 * - Renders bespoke AI-directed Canvas composition (`scene.aiArtwork`) directly derived from script & dialogue when present
 * - Falls back to varied dynamic life-scene compositions + matched everyday symbols when offline/unbuilt
 */
export function drawIllustratedStoryScene(params: {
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
  const { ctx, W, H, scene, sceneIdx, totalScenes, currentTime, spokenProgress, palette, visualStyle } = params;

  if (scene?.aiArtwork && scene.aiArtwork.elements?.length > 0) {
    renderAiSceneArtwork({
      ctx,
      W,
      H,
      artwork: scene.aiArtwork,
      scene,
      sceneIdx,
      totalScenes,
      t: currentTime,
      spokenProgress,
      palette
    });
    return;
  }

  const isLight = visualStyle === 'minimal-swiss';
  const plan = analyzeIllustratedScene(scene, sceneIdx, totalScenes);
  const textHash = parseInt(hashString(`${scene?.text || ''}:${sceneIdx}`), 36) || sceneIdx;
  const layoutVariant = textHash % 3;

  // Determine live talking mouth intensity (high while voice is active 0.04..0.95)
  const isSpeaking = spokenProgress > 0.02 && spokenProgress < 0.97;
  const talkingIntensity = isSpeaking ? 0.35 + 0.65 * Math.abs(Math.sin(currentTime * 15)) : 0.05;

  // 1. Real-world stage environment backdrop
  drawLifeBackdrop(ctx, W, H, plan.setting, currentTime, palette, isLight);
  if (/mưa|rain/.test((scene?.text || '').toLowerCase())) {
    drawAmbianceParticles(ctx, W, H, 'rain', currentTime);
  } else if (/tim|yêu|follow|cảm ơn/.test((scene?.text || '').toLowerCase())) {
    drawAmbianceParticles(ctx, W, H, 'hearts', currentTime);
  } else if (/nhanh|giây|tốc độ|lướt/.test((scene?.text || '').toLowerCase())) {
    drawAmbianceParticles(ctx, W, H, 'speed', currentTime);
  }

  const stageCy = H > W ? H * 0.50 : H * 0.52;
  const charScale = Math.min(W, H) / 480;

  // 2. Character(s) staged dynamically with hash-varied position & facing
  const charX = layoutVariant === 1 ? W * 0.68 : layoutVariant === 2 ? W * 0.5 : W * 0.30;
  if (plan.mood === 'dialogue') {
    drawPersonCharacter({
      ctx,
      x: W * 0.28,
      y: stageCy + 14,
      scale: charScale * 0.95,
      isMale: false,
      mood: 'confident',
      t: currentTime,
      talkingIntensity: talkingIntensity * 0.9,
      shirtColor: palette.accent,
      hairColor: '#1e1b4b'
    });
    drawPersonCharacter({
      ctx,
      x: W * 0.72,
      y: stageCy + 16,
      scale: charScale * 0.95,
      isMale: true,
      mood: 'surprised',
      t: currentTime + 0.8,
      talkingIntensity: talkingIntensity * 0.3,
      shirtColor: palette.accent2,
      hairColor: '#09090b',
      flipX: true
    });
  } else {
    drawPersonCharacter({
      ctx,
      x: charX,
      y: stageCy + 8,
      scale: charScale * (layoutVariant === 2 ? 1.05 : 1.15),
      isMale: plan.isMalePrimary,
      mood: plan.mood,
      t: currentTime,
      talkingIntensity,
      shirtColor: sceneIdx % 2 === 0 ? palette.accent : palette.accent2,
      hairColor: '#18181b',
      flipX: layoutVariant === 1
    });
  }

  // 3. Real everyday objects matching the words spoken, popping in smoothly
  const propSpots =
    plan.mood === 'dialogue' || layoutVariant === 2
      ? [
          { x: W * 0.5, y: H * 0.26, sz: Math.min(W, H) * 0.14 },
          { x: W * 0.18, y: H * 0.28, sz: Math.min(W, H) * 0.11 },
          { x: W * 0.82, y: H * 0.28, sz: Math.min(W, H) * 0.11 }
        ]
      : layoutVariant === 1
        ? [
            { x: W * 0.28, y: H * 0.34, sz: Math.min(W, H) * 0.16 },
            { x: W * 0.22, y: H * 0.54, sz: Math.min(W, H) * 0.13 },
            { x: W * 0.48, y: H * 0.22, sz: Math.min(W, H) * 0.12 }
          ]
        : [
            { x: W * 0.72, y: H * 0.34, sz: Math.min(W, H) * 0.16 },
            { x: W * 0.78, y: H * 0.54, sz: Math.min(W, H) * 0.13 },
            { x: W * 0.54, y: H * 0.22, sz: Math.min(W, H) * 0.12 }
          ];

  plan.props.forEach((prop, idx) => {
    const triggerAt = idx * 0.22;
    const pop = easeOutBack(Math.max(0.25, Math.min(1, (spokenProgress - triggerAt) / 0.22 + 0.35)));
    drawEverydayProp(ctx, prop, propSpots[idx].x, propSpots[idx].y, propSpots[idx].sz, currentTime + idx, pop);
  });

  // 4. Floating Comic/Editorial Speech Callout Pill matching spoken focus
  const calloutPop = easeOutBack(Math.min(1, 0.3 + spokenProgress * 1.6));
  if (calloutPop > 0.1 && plan.calloutText) {
    ctx.save();
    const bx = W * 0.5;
    const by = H * 0.14;
    ctx.translate(bx, by);
    ctx.scale(calloutPop, calloutPop);
    ctx.font = `800 ${Math.round(Math.max(14, W * (plan.statText ? 0.052 : 0.036)))}px "Be Vietnam Pro", sans-serif`;
    const bw = Math.min(W * 0.82, ctx.measureText(plan.calloutText).width + 36);
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    rrect(ctx, -bw / 2, -22, bw, 44, 18);
    ctx.fill();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 3;
    ctx.stroke();

    // Small comic speech tail pointing down-left toward speaker
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.beginPath();
    ctx.moveTo(-bw * 0.18, 21);
    ctx.lineTo(-bw * 0.26, 33);
    ctx.lineTo(-bw * 0.06, 21);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#09090b';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(plan.calloutText, 0, 1);
    ctx.restore();
  }
}

import type { SceneItem, SeoAnalysis } from '@/types/studio';
import { getEffectiveSceneDuration } from '@/lib/utils';

const POWER_HOOK_WORDS = [
  'đừng',
  'bí mật',
  'sự thật',
  'sai lầm',
  'tại sao',
  'cảnh báo',
  'không ngờ',
  'cách',
  'mẹo',
  'triệu',
  'giây',
  'miễn phí',
  'nếu'
];

const CTA_WORDS = [
  'follow',
  'theo dõi',
  'lưu',
  'bình luận',
  'comment',
  'chia sẻ',
  'share',
  'đăng ký',
  'thả tim'
];

const STOP_WORDS = new Set([
  'và',
  'của',
  'là',
  'có',
  'cho',
  'này',
  'đó',
  'những',
  'các',
  'một',
  'với',
  'trong',
  'khi',
  'để',
  'không',
  'được',
  'người',
  'bạn',
  'tôi',
  'mình',
  'nếu',
  'thì',
  'lại',
  'nhưng',
  'rất'
]);

export function analyzeSeoAndRetention(title: string, scenes: SceneItem[]): SeoAnalysis {
  const cleanTexts = scenes.map((s) => s.text.replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim()).filter(Boolean);
  const fullText = `${title} ${cleanTexts.join(' ')}`.trim();
  const totalWords = cleanTexts.join(' ').split(/\s+/).filter(Boolean).length;
  const totalDuration = scenes.reduce((acc, s) => acc + getEffectiveSceneDuration(s), 0);
  const wordsPerSec = totalDuration > 0 ? Math.round((totalWords / totalDuration) * 10) / 10 : 0;

  const hook = (cleanTexts[0] || title || '').toLowerCase();
  let hookScore = 45;
  if (hook.length >= 20 && hook.length <= 95) hookScore += 20;
  if (/[?0-9!]/.test(hook)) hookScore += 15;
  if (POWER_HOOK_WORDS.some((w) => hook.includes(w))) hookScore += 20;
  hookScore = Math.min(100, hookScore);

  let pacingScore = 50;
  if (wordsPerSec >= 2.2 && wordsPerSec <= 3.4) pacingScore = 95;
  else if (wordsPerSec >= 1.6 && wordsPerSec <= 4.0) pacingScore = 76;

  const last = (cleanTexts[cleanTexts.length - 1] || '').toLowerCase();
  const hasCta = CTA_WORDS.some((w) => last.includes(w));
  const ctaScore = hasCta ? 95 : 40;

  // Keyword frequency extraction
  const freq = new Map<string, number>();
  fullText
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .forEach((w) => freq.set(w, (freq.get(w) || 0) + 1));

  const keywords = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([w]) => w);

  const warnings: string[] = [];
  const suggestions: string[] = [];

  if (hookScore < 75) {
    warnings.push('Hook 3 giây đầu chưa đủ mạnh để giữ người xem dừng lướt.');
    suggestions.push('Thêm con số cụ thể, câu hỏi ngược đời hoặc từ khóa gây tò mò vào Cảnh 1.');
  }
  if (wordsPerSec > 3.5) {
    warnings.push(`Nhịp đọc khá nhanh (${wordsPerSec} từ/giây), dễ làm người xem bị ngộp.`);
    suggestions.push('Rút gọn mỗi cảnh xuống 12–16 từ để phụ đề dễ đọc hơn.');
  } else if (wordsPerSec < 2.0 && totalWords > 0) {
    warnings.push(`Nhịp đọc hơi chậm (${wordsPerSec} từ/giây), dễ tụt retention.`);
    suggestions.push('Tăng tốc độ đọc lên 1.05x–1.15x hoặc cắt bớt khoảng lặng.');
  }
  if (!hasCta) {
    warnings.push('Cảnh cuối thiếu lời kêu gọi hành động (Follow / Bình luận / Lưu).');
    suggestions.push('Đặt một câu hỏi ngắn ở cuối video để tăng tỷ lệ bình luận.');
  }
  if (scenes.length < 3) {
    suggestions.push('Chia kịch bản thành tối thiểu 3–5 nhịp cắt để đổi khung hình liên tục.');
  }

  const overallScore = Math.round(hookScore * 0.4 + pacingScore * 0.35 + ctaScore * 0.25);

  return {
    overallScore,
    hookScore,
    pacingScore,
    ctaScore,
    wordsPerSec,
    estimatedSec: Math.round(totalDuration),
    keywords,
    warnings,
    suggestions
  };
}

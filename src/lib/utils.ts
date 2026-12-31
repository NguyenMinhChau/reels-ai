import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { AspectRatio, ContentFormat } from '@/types/studio';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function sanitizeHttpUrl(rawUrl: string | undefined | null, fallback = ''): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

export function hashString(str: string): string {
  let hash = 2166136261;
  const input = String(str || '');
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function formatTimeMMSS(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds || 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins < 10 ? `0${mins}` : mins}:${secs < 10 ? `0${secs}` : secs}`;
}

export function formatCompactNumber(n: number): string {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2).replace(/\.00$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(num);
}

export function formatDateTimeVN(iso: string): string {
  if (!iso) return 'Chưa đặt lịch';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Chưa đặt lịch';
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit'
  });
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function slugify(text: string): string {
  return String(text || 'reelflow')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'reelflow';
}

export function getTomorrowSlot(hour = 11, minute = 30): string {
  const d = new Date(Date.now() + 86400000);
  d.setHours(hour, minute, 0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function buildWeeklyScheduleSlots(count: number, slots = ['11:30', '20:00'], restDay = 0): string[] {
  const total = Math.max(0, count);
  if (total === 0) return [];
  const cursor = new Date(Date.now() + 86400000);
  cursor.setHours(0, 0, 0, 0);
  const results: string[] = [];
  let guard = 0;

  while (results.length < total && guard < 180) {
    guard++;
    if (restDay >= 0 && cursor.getDay() === restDay) {
      cursor.setDate(cursor.getDate() + 1);
      continue;
    }
    for (const hhmm of slots) {
      if (results.length >= total) break;
      const [hh, mm] = hhmm.split(':').map((n) => parseInt(n, 10) || 0);
      const d = new Date(cursor.getTime());
      d.setHours(hh, mm, 0, 0);
      results.push(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return results;
}

export const FORMAT_META: Record<
  ContentFormat,
  {
    id: ContentFormat;
    label: string;
    shortDesc: string;
    defaultRatio: AspectRatio;
    recommendedSec: number;
    defaultScenes: number;
    isVideo: boolean;
  }
> = {
  reels: {
    id: 'reels',
    label: 'Reels / TikTok',
    shortDesc: '9:16 • 15–60s',
    defaultRatio: '9:16',
    recommendedSec: 45,
    defaultScenes: 5,
    isVideo: true
  },
  story: {
    id: 'story',
    label: 'Story Ngắn',
    shortDesc: '9:16 • 15s',
    defaultRatio: '9:16',
    recommendedSec: 15,
    defaultScenes: 3,
    isVideo: true
  },
  'long-video': {
    id: 'long-video',
    label: 'Video Ngang',
    shortDesc: '16:9 • 1–5 phút',
    defaultRatio: '16:9',
    recommendedSec: 90,
    defaultScenes: 8,
    isVideo: true
  },
  carousel: {
    id: 'carousel',
    label: 'Carousel Slide',
    shortDesc: '4:5 • 5–6 Ảnh',
    defaultRatio: '4:5',
    recommendedSec: 0,
    defaultScenes: 5,
    isVideo: false
  },
  'post-image': {
    id: 'post-image',
    label: 'Post Card Ảnh',
    shortDesc: '4:5 / 1:1 • PNG',
    defaultRatio: '4:5',
    recommendedSec: 0,
    defaultScenes: 1,
    isVideo: false
  },
  'post-text': {
    id: 'post-text',
    label: 'Post Threads/FB',
    shortDesc: 'Bài viết Viral',
    defaultRatio: '1:1',
    recommendedSec: 0,
    defaultScenes: 0,
    isVideo: false
  }
};

export function getEffectiveSceneDuration(sc: { durationSec?: number; audioDurationSec?: number }): number {
  const custom = Number(sc.durationSec) || 0;
  const audio = Number(sc.audioDurationSec) || 0;
  return Math.max(0.8, custom || 3, audio);
}

/**
 * Splits Vietnamese narration cleanly at punctuation boundaries into natural,
 * non-choppy subtitle clauses sized for mobile/desktop readability.
 */
export function splitCaptionClauses(rawText: string, maxWordsPerBlock = 11): string[] {
  const clean = String(rawText || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
  if (!clean) return [];

  // Split at natural pause punctuation while keeping trailing marks attached
  const rawParts = clean
    .split(/(?<=[,.;:!?\u2014\u2013])\s+|\s+[—–]\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  const countWords = (s: string) => s.split(/\s+/).filter(Boolean).length;

  for (const part of rawParts) {
    const words = part.split(/\s+/).filter(Boolean);
    if (words.length <= maxWordsPerBlock) {
      const prev = chunks[chunks.length - 1];
      if (prev && countWords(prev) + words.length <= maxWordsPerBlock && (words.length <= 4 || countWords(prev) <= 4)) {
        chunks[chunks.length - 1] = `${prev} ${part}`;
      } else {
        chunks.push(part);
      }
      continue;
    }

    // Long clause without commas: balance cleanly into ~equal halves instead of tiny trailing shards
    const partsCount = Math.ceil(words.length / maxWordsPerBlock);
    const perPart = Math.ceil(words.length / partsCount);
    for (let i = 0; i < words.length; i += perPart) {
      chunks.push(words.slice(i, i + perPart).join(' '));
    }
  }

  return chunks.length > 0 ? chunks : [clean];
}

export const RATIO_SPECS: Record<AspectRatio, { w: number; h: number; label: string }> = {
  '9:16': { w: 540, h: 960, label: '9:16 Dọc' },
  '4:5': { w: 540, h: 675, label: '4:5 Feed' },
  '1:1': { w: 540, h: 540, label: '1:1 Vuông' },
  '16:9': { w: 960, h: 540, label: '16:9 Ngang' }
};

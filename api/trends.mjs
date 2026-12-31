/**
 * Server-side Trend & News Aggregator (replaces unreliable client CORS proxies)
 * Fetches Google News / VNExpress RSS directly from Vercel serverless and sanitizes output.
 */
const FEED_MAP = {
  all: [
    'https://news.google.com/rss?hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/tin-moi-nhat.rss'
  ],
  tech: [
    'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/so-hoa.rss'
  ],
  finance: [
    'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/kinh-doanh.rss'
  ],
  life: [
    'https://news.google.com/rss/search?q=%C4%91%E1%BB%9Di+s%E1%BB%91ng+gia+%C4%91%C3%ACnh+m%E1%BA%B9o+v%E1%BA%B7t&hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/doi-song.rss'
  ],
  health: [
    'https://news.google.com/rss/headlines/section/topic/HEALTH?hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/suc-khoe.rss'
  ],
  science: [
    'https://news.google.com/rss/headlines/section/topic/SCIENCE?hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/khoa-hoc.rss'
  ],
  comedy: [
    'https://news.google.com/rss/search?q=xu+h%C6%B0%E1%BB%9Bng+c%E1%BB%99ng+%C4%91%E1%BB%93ng+m%E1%BA%A1ng+vi%E1%BB%87t+nam&hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/cuoi.rss'
  ],
  overseas: [
    'https://news.google.com/rss/search?q=ng%C6%B0%E1%BB%9Di+vi%E1%BB%87t+%E1%BB%9F+n%C6%B0%E1%BB%9Bc+ngo%C3%A0i+du+h%E1%BB%8Dc+sinh&hl=vi&gl=VN&ceid=VN:vi',
    'https://vnexpress.net/rss/the-gioi.rss'
  ]
};

function decodeEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    return '';
  } catch {
    return '';
  }
}

function extractTag(block, tag) {
  const rx = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(rx);
  return m ? decodeEntities(m[1]) : '';
}

function parseRssItems(xmlText) {
  const items = [];
  const matches = String(xmlText || '').match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const raw of matches.slice(0, 15)) {
    const fullTitle = extractTag(raw, 'title');
    if (!fullTitle) continue;
    const parts = fullTitle.split(/\s+[-–]\s+/);
    const title = parts.length > 1 ? parts.slice(0, -1).join(' - ').trim() : fullTitle;
    const publisher = parts.length > 1 ? parts[parts.length - 1].trim() : 'Báo chí Việt Nam';
    const description = extractTag(raw, 'description') || title;
    const url = sanitizeHttpUrl(extractTag(raw, 'link'));
    const pubDate = extractTag(raw, 'pubDate');
    items.push({ title, publisher, description, url, pubDate });
  }
  return items;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const niche = String(req.query?.niche || 'all').toLowerCase();
  const customQuery = String(req.query?.q || '').trim().slice(0, 120);

  const feeds = [...(FEED_MAP[niche] || FEED_MAP.all)];
  if (customQuery) {
    feeds.unshift(
      `https://news.google.com/rss/search?q=${encodeURIComponent(customQuery)}&hl=vi&gl=VN&ceid=VN:vi`
    );
  }

  const results = [];
  const seen = new Set();

  for (const feedUrl of feeds) {
    if (results.length >= 12) break;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 7000);
      const upstream = await fetch(feedUrl, {
        headers: { 'User-Agent': 'ReelFlowStudio/3.0 (+https://vercel.app)' },
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!upstream.ok) continue;
      const xml = await upstream.text();
      for (const item of parseRssItems(xml)) {
        const key = item.title.toLowerCase().slice(0, 72);
        if (!seen.has(key)) {
          seen.add(key);
          results.push(item);
        }
        if (results.length >= 12) break;
      }
    } catch {
      // Try next feed silently
    }
  }

  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  return res.status(200).json({
    niche,
    fetchedAt: new Date().toISOString(),
    items: results
  });
}

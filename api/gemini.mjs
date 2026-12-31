import crypto from 'node:crypto';

/**
 * Vercel Serverless Gemini API Proxy (/v1beta/:path* -> /api/gemini?sub=:path*)
 * Keeps GEMINI_API_KEY safely in Vercel Environment Variables while allowing optional client override.
 */
const ALLOWED_SUBPATH_RX = /^(?:models(?:\/[a-zA-Z0-9._:-]+)?|interactions|voices)$/;

function timingSafeMatch(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || '')).digest();
  const hb = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: { message: 'Method not allowed' } });
  }

  const expectedPin = String(process.env.STUDIO_ACCESS_TOKEN || '').trim();
  if (expectedPin) {
    const providedPin = String(req.headers['x-studio-token'] || req.query?.token || '').trim();
    if (!providedPin || !timingSafeMatch(providedPin, expectedPin)) {
      return res.status(403).json({ error: { message: 'Mã PIN truy cập không hợp lệ.' } });
    }
  }

  const rawSub = Array.isArray(req.query?.sub) ? req.query.sub.join('/') : String(req.query?.sub || '');
  const cleanSub = rawSub.replace(/^\/+/, '').trim();
  if (!ALLOWED_SUBPATH_RX.test(cleanSub)) {
    return res.status(400).json({ error: { message: 'Unsupported Gemini endpoint path' } });
  }

  const apiKey = String(
    req.headers['x-goog-api-key'] ||
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.VITE_GEMINI_API_KEY ||
      ''
  ).trim();
  if (!apiKey) {
    return res.status(401).json({
      error: { message: 'Chưa cấu hình GEMINI_API_KEY trên Vercel hoặc trong Cài đặt.' }
    });
  }

  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query || {})) {
    if (k === 'sub' || k === 'key' || k === 'token') continue;
    if (Array.isArray(v)) {
      v.forEach((item) => params.append(k, String(item)));
    } else if (v !== undefined) {
      params.append(k, String(v));
    }
  }

  const qs = params.toString();
  const targetUrl = `https://generativelanguage.googleapis.com/v1beta/${cleanSub}${qs ? `?${qs}` : ''}`;

  try {
    const init = {
      method: req.method,
      headers: {
        'x-goog-api-key': apiKey,
        ...(req.method === 'POST' ? { 'Content-Type': 'application/json' } : {})
      },
      ...(req.method === 'POST'
        ? { body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}) }
        : {})
    };

    const upstream = await fetch(targetUrl, init);
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(upstream.status).send(buf);
  } catch (err) {
    return res.status(502).json({
      error: { message: err?.message || 'Upstream Gemini request failed' }
    });
  }
}

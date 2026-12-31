import crypto from 'node:crypto';

/**
 * Vercel Serverless OpenAI Proxy (/api/openai?endpoint=chat/completions)
 * Allows using OPENAI_API_KEY from Vercel Environment Variables or client override.
 */
const ALLOWED_ENDPOINTS = new Set(['chat/completions', 'audio/speech', 'models']);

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
    const providedPin = String(req.headers['x-studio-token'] || '').trim();
    if (!providedPin || !timingSafeMatch(providedPin, expectedPin)) {
      return res.status(403).json({ error: { message: 'Mã PIN truy cập không hợp lệ.' } });
    }
  }

  const endpoint = String(req.query?.endpoint || 'chat/completions').replace(/^\/+/, '');
  if (!ALLOWED_ENDPOINTS.has(endpoint)) {
    return res.status(400).json({ error: { message: 'Unsupported OpenAI endpoint' } });
  }

  const apiKey = String(
    req.headers['x-openai-key'] ||
      process.env.OPENAI_API_KEY ||
      process.env.VITE_OPENAI_API_KEY ||
      ''
  ).trim();
  if (!apiKey) {
    return res.status(401).json({
      error: { message: 'Chưa cấu hình OPENAI_API_KEY trên Vercel hoặc trong Cài đặt.' }
    });
  }

  try {
    const upstream = await fetch(`https://api.openai.com/v1/${endpoint}`, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(req.method === 'POST' ? { 'Content-Type': 'application/json' } : {})
      },
      ...(req.method === 'POST'
        ? { body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}) }
        : {})
    });

    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(upstream.status).send(buf);
  } catch (err) {
    return res.status(502).json({
      error: { message: err?.message || 'Upstream OpenAI request failed' }
    });
  }
}

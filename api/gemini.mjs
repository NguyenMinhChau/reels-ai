/**
 * Vercel Serverless Gemini API Proxy (/v1beta/:path* -> /api/gemini?sub=:path*)
 * Lets mobile clients keep GEMINI_API_KEY in Vercel Environment Variables instead of browser storage.
 */
const ALLOWED_SUBPATH_RX = /^(?:models(?:\/[a-zA-Z0-9._:-]+)?|interactions|voices)$/;

export default async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'POST') {
        return res.status(405).json({ error: { message: 'Method not allowed' } });
    }

    const expectedPin = String(process.env.STUDIO_ACCESS_TOKEN || '').trim();
    if (expectedPin) {
        const providedPin = String(req.headers['x-studio-token'] || req.query?.token || '').trim();
        if (providedPin !== expectedPin) {
            return res.status(403).json({ error: { message: 'Invalid STUDIO_ACCESS_TOKEN' } });
        }
    }

    const rawSub = Array.isArray(req.query?.sub) ? req.query.sub.join('/') : String(req.query?.sub || '');
    const cleanSub = rawSub.replace(/^\/+/, '').trim();
    if (!ALLOWED_SUBPATH_RX.test(cleanSub)) {
        return res.status(400).json({ error: { message: 'Unsupported Gemini endpoint path' } });
    }

    const apiKey = String(process.env.GEMINI_API_KEY || req.headers['x-goog-api-key'] || '').trim();
    if (!apiKey) {
        return res.status(401).json({
            error: { message: 'Missing GEMINI_API_KEY on Vercel server or x-goog-api-key header' }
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
        const text = await upstream.text();
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        return res.status(upstream.status).send(text);
    } catch (err) {
        return res.status(502).json({
            error: { message: err?.message || 'Upstream Gemini request failed' }
        });
    }
}

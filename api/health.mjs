/**
 * Capability discovery endpoint so the frontend knows immediately on load
 * whether server-side Gemini/OpenAI keys are configured on Vercel.
 */
export default function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  res.setHeader('Cache-Control', 'no-store');
  const hasGemini = Boolean(
    String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.VITE_GEMINI_API_KEY || '').trim()
  );
  const hasOpenAi = Boolean(
    String(process.env.OPENAI_API_KEY || process.env.VITE_OPENAI_API_KEY || '').trim()
  );
  return res.status(200).json({
    ok: true,
    geminiConfigured: hasGemini,
    openaiConfigured: hasOpenAi,
    pinRequired: Boolean(String(process.env.STUDIO_ACCESS_TOKEN || '').trim()),
    viTtsAvailable: true
  });
}

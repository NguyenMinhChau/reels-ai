import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function findPythonWithEdgeTts(): string | null {
  const candidates = [
    path.join(os.homedir(), '.cache', 'voicebox', 'backend', 'venv', 'bin', 'python'),
    'python3'
  ];
  for (const bin of candidates) {
    if (bin === 'python3' || fs.existsSync(bin)) return bin;
  }
  return null;
}

function execFileAsync(bin: string, args: string[], timeoutMs = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const child = execFile(bin, args, { timeout: timeoutMs }, (err, _out, stderr) => {
        if (err) return reject(new Error(stderr || err.message));
        resolve();
      });
      child.on('error', (err) => reject(err));
    } catch (err) {
      reject(err);
    }
  });
}

async function runLocalViTts(payload: {
  text?: string;
  voice?: string;
  rate?: number;
  allowMacFallback?: boolean;
}): Promise<{ buffer: Buffer; mime: string }> {
  const text = String(payload?.text || '').trim().slice(0, 2500);
  if (!text) throw new Error('Thiếu nội dung lời thoại.');

  const allowedVoices = new Set([
    'vi-VN-HoaiMyNeural',
    'vi-VN-NamMinhNeural',
    'en-US-AriaNeural',
    'en-US-GuyNeural'
  ]);
  const voice = payload?.voice && allowedVoices.has(payload.voice) ? payload.voice : 'vi-VN-HoaiMyNeural';
  const rateNum = Number(payload?.rate) || 1.0;
  const pct = Math.max(-35, Math.min(50, Math.round((rateNum - 1.0) * 100)));
  const rateStr = pct >= 0 ? `+${pct}%` : `${pct}%`;

  const pyBin = findPythonWithEdgeTts();
  const baseTmp = path.join(os.tmpdir(), `reelflow-tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  const tmpMp3 = `${baseTmp}.mp3`;
  // Never mutate voice or rate across retries; consistency beats silent drift
  const pyCode = [
    'import asyncio, sys, edge_tts',
    'async def run():',
    '    txt, v, r, out_p = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]',
    '    last_err = None',
    '    for _ in range(2):',
    '        try:',
    '            comm = edge_tts.Communicate(txt, v, rate=r)',
    '            await asyncio.wait_for(comm.save(out_p), timeout=12.0)',
    '            return',
    '        except Exception as exc:',
    '            last_err = exc',
    '            await asyncio.sleep(0.35)',
    '    raise last_err',
    'asyncio.run(run())'
  ].join('\n');

  try {
    if (pyBin) {
      await execFileAsync(pyBin, ['-c', pyCode, text, voice, rateStr, tmpMp3], 26000);
      const audioBuf = fs.readFileSync(tmpMp3);
      if (audioBuf.length >= 64) return { buffer: audioBuf, mime: 'audio/mpeg' };
    }
    throw new Error('Edge TTS không khả dụng local.');
  } catch (edgeErr) {
    // Only use macOS native voice if explicitly requested, never mid-batch
    if (process.platform === 'darwin' && payload?.allowMacFallback) {
      const aiffPath = `${baseTmp}.aiff`;
      const wavPath = `${baseTmp}.wav`;
      const macVoice = voice.startsWith('en-') ? 'Samantha' : 'Linh';
      const sayWpm = String(Math.max(115, Math.min(230, Math.round(155 * rateNum))));
      try {
        await execFileAsync('say', ['-v', macVoice, '-r', sayWpm, '-o', aiffPath, text], 15000);
        await execFileAsync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', aiffPath, wavPath], 15000);
        const buf = fs.readFileSync(wavPath);
        if (buf.length >= 64) return { buffer: buf, mime: 'audio/wav' };
      } catch {
        // Fall through to GTranslate fallback below
      } finally {
        try { fs.unlinkSync(aiffPath); } catch { /* ignore */ }
        try { fs.unlinkSync(wavPath); } catch { /* ignore */ }
      }
    }
    try {
      const tl = voice.startsWith('en-') ? 'en' : 'vi';
      const words = text.replace(/\s+/g, ' ').trim().split(' ');
      const chunks: string[] = [];
      let cur = '';
      for (const w of words) {
        if ((cur + ' ' + w).trim().length <= 170) cur = (cur + ' ' + w).trim();
        else { if (cur) chunks.push(cur); cur = w; }
      }
      if (cur) chunks.push(cur);
      const bufs: Buffer[] = [];
      for (const c of chunks) {
        const u = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${tl}&q=${encodeURIComponent(c)}`;
        const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (r.ok) bufs.push(Buffer.from(await r.arrayBuffer()));
      }
      const merged = Buffer.concat(bufs);
      if (merged.length >= 64) return { buffer: merged, mime: 'audio/mpeg' };
    } catch {
      // Return original Edge TTS error below
    }
    throw edgeErr;
  } finally {
    try { fs.unlinkSync(tmpMp3); } catch { /* ignore */ }
  }
}

function syncLocalEnvFromDisk(mode = 'development') {
  const env = loadEnv(mode, __dirname, '');
  const gemini = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.VITE_GEMINI_API_KEY;
  const openai = env.OPENAI_API_KEY || env.VITE_OPENAI_API_KEY;
  const token = env.STUDIO_ACCESS_TOKEN;
  if (gemini !== undefined) process.env.GEMINI_API_KEY = gemini;
  if (openai !== undefined) process.env.OPENAI_API_KEY = openai;
  if (token !== undefined) process.env.STUDIO_ACCESS_TOKEN = token;
}

function vercelApiDevPlugin(): Plugin {
  return {
    name: 'vercel-api-dev-bridge',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || '';
        if (!rawUrl.startsWith('/api/') && !rawUrl.startsWith('/v1beta/')) {
          return next();
        }
        syncLocalEnvFromDisk(server.config.mode || 'development');
        try {
          const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const rawBody = Buffer.concat(chunks).toString('utf8');
          let parsedBody: unknown = rawBody;
          if (rawBody && (req.headers['content-type'] || '').includes('application/json')) {
            try {
              parsedBody = JSON.parse(rawBody);
            } catch {
              parsedBody = rawBody;
            }
          }

          if (parsedUrl.pathname === '/api/vi-tts' || parsedUrl.pathname === '/api/local/vi-tts') {
            if (req.method !== 'POST') {
              res.statusCode = 405;
              res.end('Method not allowed');
              return;
            }
            const ttsRes = await runLocalViTts((parsedBody as { text?: string; voice?: string; rate?: number; allowMacFallback?: boolean }) || {});
            res.statusCode = 200;
            res.setHeader('Content-Type', ttsRes.mime);
            res.setHeader('Cache-Control', 'no-store');
            res.end(ttsRes.buffer);
            return;
          }

          let modulePath = '';
          const query: Record<string, string> = {};
          parsedUrl.searchParams.forEach((v, k) => {
            query[k] = v;
          });

          if (parsedUrl.pathname === '/api/health') {
            modulePath = './api/health.mjs';
          } else if (parsedUrl.pathname === '/api/trends') {
            modulePath = './api/trends.mjs';
          } else if (parsedUrl.pathname === '/api/gemini' || parsedUrl.pathname.startsWith('/v1beta/')) {
            modulePath = './api/gemini.mjs';
            if (parsedUrl.pathname.startsWith('/v1beta/')) {
              query.sub = parsedUrl.pathname.replace(/^\/v1beta\//, '');
            }
          } else if (parsedUrl.pathname === '/api/openai') {
            modulePath = './api/openai.mjs';
          } else {
            return next();
          }

          const mod = await import(/* @vite-ignore */ path.resolve(__dirname, modulePath));
          const fakeReq = { method: req.method, headers: req.headers, query, body: parsedBody };
          const fakeRes = {
            setHeader: (k: string, v: string) => res.setHeader(k, v),
            status: (code: number) => {
              res.statusCode = code;
              return fakeRes;
            },
            json: (data: unknown) => {
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify(data));
              return fakeRes;
            },
            send: (data: Buffer | string) => {
              res.end(data);
              return fakeRes;
            }
          };
          await mod.default(fakeReq, fakeRes);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Dev API error' }));
        }
      });
    }
  };
}

export default defineConfig(({ mode }) => {
  syncLocalEnvFromDisk(mode);

  return {
    plugins: [react(), tailwindcss(), vercelApiDevPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src')
      }
    },
    build: {
      outDir: 'dist',
      sourcemap: false
    }
  };
});

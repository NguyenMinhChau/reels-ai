from http.server import BaseHTTPRequestHandler
import asyncio
import io
import json
import re
import urllib.parse
import urllib.request
import edge_tts

ALLOWED_VOICES = {
    'vi-VN-HoaiMyNeural',
    'vi-VN-NamMinhNeural',
    'en-US-AriaNeural',
    'en-US-GuyNeural',
}


def clamp_rate(raw_rate) -> str:
    try:
        val = float(raw_rate)
    except Exception:
        return '+0%'
    pct = max(-35, min(50, round((val - 1.0) * 100)))
    return f'+{pct}%' if pct >= 0 else f'{pct}%'


def clamp_pitch(raw_pitch) -> str:
    if isinstance(raw_pitch, str) and re.match(r'^[+-]?\d{1,2}Hz$', raw_pitch.strip()):
        return raw_pitch.strip()
    try:
        hz = max(-20, min(20, int(raw_pitch)))
        return f'+{hz}Hz' if hz >= 0 else f'{hz}Hz'
    except Exception:
        return '+0Hz'


def split_tts_chunks(text: str, max_len: int = 170) -> list[str]:
    clean = re.sub(r'\s+', ' ', str(text or '')).strip()
    if len(clean) <= max_len:
        return [clean] if clean else []
    chunks = []
    cur = ''
    for part in re.split(r'(?<=[,.;:!?])\s+', clean):
        if len(cur) + len(part) + 1 <= max_len:
            cur = f'{cur} {part}'.strip() if cur else part
        else:
            if cur:
                chunks.append(cur)
            while len(part) > max_len:
                cut = part.rfind(' ', 0, max_len)
                if cut <= 20:
                    cut = max_len
                chunks.append(part[:cut].strip())
                part = part[cut:].strip()
            cur = part
    if cur:
        chunks.append(cur)
    return chunks


def synth_gtranslate_mp3(text: str, voice: str) -> bytes:
    tl = 'en' if str(voice or '').startswith('en-') else 'vi'
    out = io.BytesIO()
    for chunk in split_tts_chunks(text, 170):
        qs = urllib.parse.urlencode({'ie': 'UTF-8', 'client': 'tw-ob', 'tl': tl, 'q': chunk})
        url = f'https://translate.googleapis.com/translate_tts?{qs}'
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=8) as resp:
            part_bytes = resp.read()
            if part_bytes:
                out.write(part_bytes)
    data = out.getvalue()
    if len(data) < 64:
        raise RuntimeError('Fallback TTS returned empty audio')
    return data


async def synth_mp3(text: str, voice: str, rate: str, pitch: str) -> bytes:
    last_err = None
    # Keep exact voice, rate, and pitch across retries so narration never shifts mid-video
    attempts = [(voice, rate, pitch), (voice, rate, pitch)]
    for idx, (v, r, p) in enumerate(attempts):
        try:
            comm = edge_tts.Communicate(text, v, rate=r, pitch=p)
            buf = io.BytesIO()

            async def _collect():
                async for chunk in comm.stream():
                    if chunk.get('type') == 'audio' and chunk.get('data'):
                        buf.write(chunk['data'])

            await asyncio.wait_for(_collect(), timeout=9.0)
            data = buf.getvalue()
            if len(data) >= 64:
                return data
        except Exception as exc:
            last_err = exc
            if idx < len(attempts) - 1:
                await asyncio.sleep(0.25)
    try:
        return await asyncio.to_thread(synth_gtranslate_mp3, text, voice)
    except Exception:
        raise last_err or RuntimeError('Edge TTS returned empty audio')


class handler(BaseHTTPRequestHandler):
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()

    def do_POST(self):
        try:
            length = int(self.headers.get('Content-Length') or 0)
            if length <= 0 or length > 131072:
                return self._send_json(400, {'error': 'Invalid payload size'})
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode('utf-8'))
            text = str(payload.get('text') or '').strip()[:2500]
            if not text:
                return self._send_json(400, {'error': 'Thiếu nội dung lời thoại.'})
            voice = payload.get('voice')
            if voice not in ALLOWED_VOICES:
                voice = 'vi-VN-HoaiMyNeural'
            rate = clamp_rate(payload.get('rate', 1.0))
            pitch = clamp_pitch(payload.get('pitch', 0))

            audio_bytes = asyncio.run(synth_mp3(text, voice, rate, pitch))
            if len(audio_bytes) < 64:
                return self._send_json(502, {'error': 'Edge TTS trả về âm thanh rỗng.'})

            self.send_response(200)
            self.send_header('Content-Type', 'audio/mpeg')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(audio_bytes)))
            self.end_headers()
            self.wfile.write(audio_bytes)
        except Exception as exc:
            self._send_json(500, {'error': str(exc)})

    def _send_json(self, code: int, data: dict):
        body = json.dumps(data).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

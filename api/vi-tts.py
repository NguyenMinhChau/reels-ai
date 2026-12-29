from http.server import BaseHTTPRequestHandler
import asyncio
import base64
import inspect
import io
import json
import re
import edge_tts

ALLOWED_VI_VOICES = {
    'vi-VN-HoaiMyNeural',
    'vi-VN-NamMinhNeural',
}

RATE_RX = re.compile(r'^[+-]\d{1,2}%$')


def create_communicate(text: str, voice: str, rate: str):
    kwargs = {}
    try:
        sig = inspect.signature(edge_tts.Communicate.__init__)
        if 'boundary' in sig.parameters:
            kwargs['boundary'] = 'WordBoundary'
        if 'rate' in sig.parameters and rate and rate != '+0%':
            kwargs['rate'] = rate
    except Exception:
        kwargs['boundary'] = 'WordBoundary'
    try:
        return edge_tts.Communicate(text, voice, **kwargs)
    except TypeError:
        return edge_tts.Communicate(text, voice)


async def synth_vi_tts(text: str, voice: str, rate: str = '+0%'):
    last_err = None
    for attempt in range(2):
        try:
            comm = create_communicate(text, voice, rate)
            buf = io.BytesIO()
            word_timings = []

            async def _collect():
                async for chunk in comm.stream():
                    ctype = chunk.get('type')
                    if ctype == 'audio' and chunk.get('data'):
                        buf.write(chunk['data'])
                    elif ctype == 'WordBoundary':
                        w_text = str(chunk.get('text') or '').strip()
                        offset_ticks = int(chunk.get('offset') or 0)
                        dur_ticks = int(chunk.get('duration') or 0)
                        if w_text:
                            start_sec = round(offset_ticks / 10_000_000.0, 3)
                            end_sec = round((offset_ticks + max(dur_ticks, 500_000)) / 10_000_000.0, 3)
                            word_timings.append({
                                'text': w_text,
                                'startSec': start_sec,
                                'endSec': max(start_sec + 0.05, end_sec)
                            })

            await asyncio.wait_for(_collect(), timeout=14.0)
            data = buf.getvalue()
            if len(data) >= 64:
                return data, word_timings
        except Exception as exc:
            last_err = exc
            if attempt == 0:
                await asyncio.sleep(0.35)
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
            if voice not in ALLOWED_VI_VOICES:
                voice = 'vi-VN-HoaiMyNeural'
            raw_rate = str(payload.get('rate') or '+0%').strip()
            rate = raw_rate if RATE_RX.match(raw_rate) else '+0%'
            want_json = str(payload.get('format') or '').lower() == 'json'

            audio_bytes, word_timings = asyncio.run(synth_vi_tts(text, voice, rate))
            if len(audio_bytes) < 64:
                return self._send_json(502, {'error': 'Edge TTS trả về âm thanh rỗng.'})

            if want_json:
                return self._send_json(200, {
                    'audioBase64': base64.b64encode(audio_bytes).decode('ascii'),
                    'mimeType': 'audio/mpeg',
                    'voice': voice,
                    'wordTimings': word_timings
                })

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

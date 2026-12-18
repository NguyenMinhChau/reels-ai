from http.server import BaseHTTPRequestHandler
import asyncio
import io
import json
import edge_tts

ALLOWED_VI_VOICES = {
    'vi-VN-HoaiMyNeural',
    'vi-VN-NamMinhNeural',
}


async def synth_vi_mp3(text: str, voice: str) -> bytes:
    last_err = None
    for attempt in range(2):
        try:
            comm = edge_tts.Communicate(text, voice)
            buf = io.BytesIO()
            async def _collect():
                async for chunk in comm.stream():
                    if chunk.get('type') == 'audio' and chunk.get('data'):
                        buf.write(chunk['data'])
            await asyncio.wait_for(_collect(), timeout=12.0)
            data = buf.getvalue()
            if len(data) >= 64:
                return data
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

            audio_bytes = asyncio.run(synth_vi_mp3(text, voice))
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

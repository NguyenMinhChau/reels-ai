#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE_DIR="$HOME/.cache/doorlessai"
CLOUDFLARED_BIN="$CACHE_DIR/bin/cloudflared"
TOKEN_FILE="$CACHE_DIR/bridge-token.txt"
SERVER_LOG="$CACHE_DIR/studio-server.log"
SERVER_PID_FILE="$CACHE_DIR/studio-server.pid"
TUNNEL_LOG="$CACHE_DIR/tunnel.log"
TUNNEL_PID_FILE="$CACHE_DIR/tunnel.pid"
TUNNEL_URL_FILE="$CACHE_DIR/tunnel-url.txt"

mkdir -p "$CACHE_DIR/bin"

if [ ! -f "$TOKEN_FILE" ]; then
  node -e "console.log(require('crypto').randomBytes(8).toString('hex'))" > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
fi
BRIDGE_TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"

if [ ! -x "$CLOUDFLARED_BIN" ]; then
  if command -v cloudflared >/dev/null 2>&1; then
    CLOUDFLARED_BIN="$(command -v cloudflared)"
  else
    echo "❌ Chưa tìm thấy cloudflared tại $CLOUDFLARED_BIN"
    exit 1
  fi
fi

is_pid_running() {
  local pf="$1"
  [ -f "$pf" ] || return 1
  local pid
  pid="$(tr -d '[:space:]' < "$pf" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

ensure_server_bg() {
  if curl -sI -X OPTIONS -H "Origin: https://reels-social.vercel.app" "http://127.0.0.1:4173/api/local/status" 2>/dev/null | grep -qi "Access-Control-Allow-Origin"; then
    echo "✅ Local Studio Server đang chạy (cổng 4173)"
    return 0
  fi
  if is_pid_running "$SERVER_PID_FILE"; then
    kill "$(cat "$SERVER_PID_FILE")" 2>/dev/null || true
    sleep 0.6
  fi
  echo "⏳ Đang khởi động Local Studio Server chạy ngầm..."
  python3 -c "import subprocess, sys; p = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=open('$SERVER_LOG', 'ab'), stderr=subprocess.STDOUT, start_new_session=True); print(p.pid)" node "$ROOT_DIR/scripts/local-studio-server.mjs" > "$SERVER_PID_FILE"
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:4173/api/local/status" >/dev/null 2>&1; then
      echo "✅ Local Studio Server đã sẵn sàng (PID $(cat "$SERVER_PID_FILE"))"
      return 0
    fi
    sleep 0.4
  done
  echo "❌ Không khởi động được Local Studio Server. Xem log: $SERVER_LOG"
  return 1
}

ensure_tunnel_bg() {
  if is_pid_running "$TUNNEL_PID_FILE" && [ -s "$TUNNEL_URL_FILE" ]; then
    echo "✅ Cloudflare Tunnel đang chạy ngầm (PID $(cat "$TUNNEL_PID_FILE"))"
    return 0
  fi
  : > "$TUNNEL_LOG"
  rm -f "$TUNNEL_URL_FILE"
  echo "⏳ Đang mở Cloudflare HTTPS Tunnel chạy ngầm..."
  python3 -c "import subprocess, sys; p = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=open('$TUNNEL_LOG', 'ab'), stderr=subprocess.STDOUT, start_new_session=True, close_fds=True); print(p.pid)" "$CLOUDFLARED_BIN" tunnel --url http://127.0.0.1:4173 > "$TUNNEL_PID_FILE"

  for _ in $(seq 1 35); do
    if grep -qE "https://[a-z0-9-]+\.trycloudflare\.com" "$TUNNEL_LOG" 2>/dev/null; then
      grep -oE "https://[a-z0-9-]+\.trycloudflare\.com" "$TUNNEL_LOG" | head -n 1 > "$TUNNEL_URL_FILE"
      return 0
    fi
    sleep 0.5
  done
  echo "❌ Chưa lấy được link trycloudflare.com. Xem log: $TUNNEL_LOG"
  return 1
}

print_connection_info() {
  local url=""
  [ -f "$TUNNEL_URL_FILE" ] && url="$(tr -d '[:space:]' < "$TUNNEL_URL_FILE" 2>/dev/null || true)"
  echo ""
  echo "=================================================================="
  echo "📱 THÔNG TIN KẾT NỐI TỪ ĐIỆN THOẠI (https://reels-social.vercel.app)"
  echo "🌐 Remote Bridge URL : ${url:-(chưa chạy)}"
  echo "🔑 Mã PIN Bridge     : $BRIDGE_TOKEN"
  echo "=================================================================="
  echo "👉 Mở tab 'Brand Kit & Key' trên điện thoại, dán 2 dòng trên & bấm Lưu!"
}

case "${1:-status}" in
  start)
    ensure_server_bg
    ensure_tunnel_bg
    print_connection_info
    ;;
  stop)
    if is_pid_running "$TUNNEL_PID_FILE"; then
      kill "$(cat "$TUNNEL_PID_FILE")" 2>/dev/null || true
      echo "🛑 Đã tắt Cloudflare Tunnel."
    fi
    rm -f "$TUNNEL_PID_FILE" "$TUNNEL_URL_FILE"
    if is_pid_running "$SERVER_PID_FILE"; then
      kill "$(cat "$SERVER_PID_FILE")" 2>/dev/null || true
      echo "🛑 Đã tắt Local Studio Server (background PID)."
    fi
    rm -f "$SERVER_PID_FILE"
    ;;
  status)
    curl -fsS "http://127.0.0.1:4173/api/local/status" >/dev/null 2>&1 \
      && echo "✅ Studio Server (4173): ONLINE" \
      || echo "❌ Studio Server (4173): OFFLINE"
    curl -fsS "http://127.0.0.1:17493/v1/audio/voices" >/dev/null 2>&1 \
      && echo "✅ Voicebox (17493): ONLINE" \
      || echo "❌ Voicebox (17493): OFFLINE"
    is_pid_running "$TUNNEL_PID_FILE" \
      && echo "✅ Cloudflare Tunnel: ONLINE (PID $(cat "$TUNNEL_PID_FILE"))" \
      || echo "❌ Cloudflare Tunnel: OFFLINE"
    print_connection_info
    ;;
  *)
    echo "Usage: $0 {start|stop|status}"
    exit 1
    ;;
esac

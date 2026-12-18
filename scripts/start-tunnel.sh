#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE_DIR="$HOME/.cache/doorlessai"
CLOUDFLARED_BIN="$CACHE_DIR/bin/cloudflared"
TOKEN_FILE="$CACHE_DIR/bridge-token.txt"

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
    echo "❌ Chưa có cloudflared tại $CLOUDFLARED_BIN"
    exit 1
  fi
fi

if ! curl -fsS "http://127.0.0.1:4173/api/local/status" >/dev/null 2>&1; then
  echo "⏳ Khởi động Reels Local Studio Server trên cổng 4173..."
  nohup node "$ROOT_DIR/scripts/local-studio-server.mjs" >"$CACHE_DIR/studio-server.log" 2>&1 &
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:4173/api/local/status" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
fi

echo "=================================================================="
echo "🌐 MỞ CẦU NỐI HTTPS TỪ XA CHO MOBILE (https://reels-social.vercel.app)"
echo "🔑 Mã PIN / Studio Token: $BRIDGE_TOKEN"
echo "👉 Copy dòng https://....trycloudflare.com bên dưới dán vào:"
echo "   Tab 'Brand Kit & Key' -> 'Remote Studio Server URL'"
echo "=================================================================="

exec "$CLOUDFLARED_BIN" tunnel --url http://127.0.0.1:4173

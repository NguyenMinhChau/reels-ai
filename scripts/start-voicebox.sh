#!/usr/bin/env bash
set -euo pipefail

VOICEBOX_DIR="${VOICEBOX_DIR:-$HOME/.cache/voicebox}"
DATA_DIR="${VOICEBOX_DATA_DIR:-$HOME/.local/share/sh.voicebox.app}"
HOST="${VOICEBOX_HOST:-127.0.0.1}"
PORT="${VOICEBOX_PORT:-17493}"

if [ ! -x "$VOICEBOX_DIR/backend/venv/bin/python" ]; then
  echo "❌ Voicebox chưa được cài ở $VOICEBOX_DIR/backend/venv"
  exit 1
fi

mkdir -p "$DATA_DIR"
export VOICEBOX_CORS_ORIGINS="${VOICEBOX_CORS_ORIGINS:-http://127.0.0.1:4173,http://localhost:4173}"
cd "$VOICEBOX_DIR"
exec "$VOICEBOX_DIR/backend/venv/bin/python" -m backend.main \
  --host "$HOST" \
  --port "$PORT" \
  --data-dir "$DATA_DIR"

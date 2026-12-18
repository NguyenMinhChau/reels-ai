#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$ROOT_DIR/renders"

echo "=== 1. Kiểm tra Node.js & FFmpeg ==="
if ! command -v node >/dev/null 2>&1; then
  echo "❌ Chưa cài Node.js. Hãy cài Node >= 20 trước."
  exit 1
fi
echo "✅ Node: $(node -v)"

if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "$ROOT_DIR/node_modules/ffmpeg-static/ffmpeg" ]; then
  echo "⏳ Đang cài FFmpeg prebuilt qua npm (ffmpeg-static)..."
  npm --prefix "$ROOT_DIR" install --save-dev ffmpeg-static
else
  echo "✅ FFmpeg đã sẵn sàng"
fi

echo ""
echo "=== 2. Cài Skill & Engine doorlessai/explainer-video ==="
if [ ! -f "$ROOT_DIR/.agents/skills/explainer-video/SKILL.md" ]; then
  npx -y skills add doorlessai/explainer-video -y || {
    echo "⚠️ Không cài được tự động qua npx skills."
  }
else
  echo "✅ Skill explainer-video đã cài tại .agents/skills/explainer-video"
fi

EXPLAINER_CACHE="$HOME/.cache/doorlessai/explainer-video"
if [ ! -d "$EXPLAINER_CACHE/.git" ]; then
  mkdir -p "$HOME/.cache/doorlessai"
  echo "⏳ Đang tải runtime Three.js/Canvas cho explainer-video vào $EXPLAINER_CACHE..."
  git clone --depth 1 https://github.com/doorlessai/explainer-video.git "$EXPLAINER_CACHE" && \
    npm --prefix "$EXPLAINER_CACHE" install || echo "⚠️ Bỏ qua clone explainer-video runtime."
else
  echo "✅ Explainer runtime đã sẵn sàng tại $EXPLAINER_CACHE"
fi
mkdir -p "$HOME/.cache/doorlessai/bin"
if [ -x "$ROOT_DIR/node_modules/ffmpeg-static/ffmpeg" ]; then
  ln -sf "$ROOT_DIR/node_modules/ffmpeg-static/ffmpeg" "$HOME/.cache/doorlessai/bin/ffmpeg"
  echo "✅ Đã liên kết ffmpeg-static cho Explainer runtime"
fi

echo ""
echo "=== 3. Kiểm tra Voicebox Local (http://127.0.0.1:17493) ==="
if curl -fsS "http://127.0.0.1:17493/profiles" >/dev/null 2>&1; then
  echo "✅ Voicebox đang chạy tại http://127.0.0.1:17493"
else
  echo "ℹ️ Voicebox chưa chạy trên cổng 17493."
  echo "   - Tải app Voicebox tại https://github.com/jamiepine/voicebox/releases"
  echo "   - Lưu ý: Máy macOS Intel (x86_64) dùng bản v0.7 (.dmg Intel); Apple Silicon dùng bản mới nhất."
  echo "   - Mở Voicebox trước khi bấm 'Tải Profile Voicebox' trên web (port 17493)."
fi

echo ""
echo "=== 4. Khởi động Reels Local Studio Server ==="
echo "Chạy lệnh sau để mở web & cầu nối local:"
echo "  cd \"$ROOT_DIR\" && npm start"
echo "Sau đó mở trình duyệt tại: http://127.0.0.1:4173"

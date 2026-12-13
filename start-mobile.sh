#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
AUTH_USERNAME="${AUTH_USERNAME:-admin}"
AUTH_PASSWORD="${AUTH_PASSWORD:-pq2026-8492}"

echo "🔐 Starting PitchQuant (Auth enabled: user=$AUTH_USERNAME)..."
AUTH_ENABLED=true AUTH_USERNAME="$AUTH_USERNAME" AUTH_PASSWORD="$AUTH_PASSWORD" \
  "$ROOT_DIR/backend/.venv/bin/uvicorn" app.main:app --app-dir "$ROOT_DIR/backend" --host 127.0.0.1 --port 8000 &
SERVER_PID=$!

sleep 2
echo "📱 Opening Cloudflare HTTPS Mobile Tunnel..."
"$ROOT_DIR/.bin/cloudflared" tunnel --url http://127.0.0.1:8000 --no-autoupdate &
TUNNEL_PID=$!

cleanup() {
  echo ""
  echo "Stopping PitchQuant & Tunnel..."
  kill $SERVER_PID $TUNNEL_PID 2>/dev/null || true
}
trap cleanup INT TERM EXIT

wait

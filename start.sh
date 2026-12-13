#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "🚀 Starting PitchQuant Backend (FastAPI on http://127.0.0.1:8000)..."
"$ROOT_DIR/backend/.venv/bin/uvicorn" app.main:app --app-dir "$ROOT_DIR/backend" --host 127.0.0.1 --port 8000 --reload &
BACKEND_PID=$!

echo "🎨 Starting PitchQuant Frontend (Vite on http://localhost:5173)..."
npm --prefix "$ROOT_DIR/frontend" run dev &
FRONTEND_PID=$!

cleanup() {
  echo ""
  echo "Stopping PitchQuant services..."
  kill $BACKEND_PID $FRONTEND_PID 2>/dev/null || true
}
trap cleanup INT TERM EXIT

wait

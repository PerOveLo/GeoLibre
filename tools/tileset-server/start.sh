#!/usr/bin/env bash
# Start the 3D Tileset Server. Optional first arg = port (default 8088).
set -e
cd "$(dirname "$0")"
PORT="${1:-8088}"
echo "Control panel: http://localhost:${PORT}/"
exec node server.mjs --port "$PORT"

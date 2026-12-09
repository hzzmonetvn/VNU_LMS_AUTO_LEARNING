#!/usr/bin/env bash
# chay: bash start.sh         -> giao dien web tai http://localhost:4321
#       bash start.sh run     -> chay thang 1 lan roi thoat
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Chua co Node.js. Cai Node 18+ truoc: https://nodejs.org"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node cua ban la $(node -v), can >= 18"
  exit 1
fi

if [ "$1" = "run" ]; then
  if [ ! -f accounts.json ] && [ ! -f token.txt ] && [ -z "$MSTOKEN" ]; then
    echo "Chua co tai khoan hoac token."
    echo "  - chay: node tick.js login"
    echo "  - hoac mo web UI (bash start.sh) de them tai khoan"
    exit 1
  fi
  shift
  exec node tick.js run "$@"
fi
exec node tick.js serve --port "${PORT:-4321}" "$@"

#!/usr/bin/env sh
# Usage: ./navyix.sh <setup|start|stop|restart|status|doctor>
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "Node.js 22.16+ is required: https://nodejs.org"; exit 1; }
exec node scripts/navyix.mjs "${1:-start}"

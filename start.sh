#!/bin/sh
# Sets up whatever is missing, then runs the API and the site until you press Ctrl+C.
set -e
cd "$(dirname "$0")"
command -v python3 >/dev/null || { echo "EcoSky needs Python 3.11 or newer: https://www.python.org/downloads/"; exit 1; }
command -v npm >/dev/null || { echo "EcoSky needs Node.js 22 or newer: https://nodejs.org"; exit 1; }

[ -x ecosky-back/.venv/bin/python ] || python3 -m venv ecosky-back/.venv
ecosky-back/.venv/bin/pip install -q -r ecosky-back/requirements.txt
[ -d ecosky-front/node_modules ] || (cd ecosky-front && npm ci --no-audit --no-fund)
(cd ecosky-front && npm run -s build)

trap 'kill 0' EXIT INT TERM
(cd ecosky-back && .venv/bin/python app.py) &
(cd ecosky-front && npm run -s start -- --port "${SITE_PORT:-3000}") &
wait

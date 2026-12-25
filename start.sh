#!/bin/sh
# Sets up whatever is missing, then runs the API and the site until you press Ctrl+C.
set -e
cd "$(dirname "$0")"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null || { echo "EcoSky needs Python 3.11 or newer: https://www.python.org/downloads/"; exit 1; }
node -e 'process.exit(+(parseInt(process.versions.node) < 22))' 2>/dev/null || { echo "EcoSky needs Node.js 22 or newer: https://nodejs.org"; exit 1; }

[ -x ecosky-back/.venv/bin/python ] || python3 -m venv ecosky-back/.venv
ecosky-back/.venv/bin/pip install -q -r ecosky-back/requirements.txt
# npm writes this file last, so it is missing or older when an install is unfinished or out of date.
[ ecosky-front/node_modules/.package-lock.json -nt ecosky-front/package-lock.json ] || (cd ecosky-front && npm ci --no-audit --no-fund)
(cd ecosky-front && npm run -s build)

trap 'kill 0' EXIT INT TERM
(cd ecosky-back && .venv/bin/python app.py) &
(cd ecosky-front && npm run -s start -- --port "${SITE_PORT:-3000}") &
wait

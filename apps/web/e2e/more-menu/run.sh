#!/bin/sh
# More menu: the theme switch closes the menu (G9 re-check), in Chrome with the real ThemeToggle and menu behaviour.
# Not part of CI (needs Chrome). Run from this folder:
#   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core ./run.sh
# Run it under the shared heavy lock: lockf /tmp/orz-heavy.lock ./run.sh
set -e
cd "$(dirname "$0")"
WEB=../..
NODE_PATH=$WEB/node_modules:$WEB/../../node_modules "$WEB/../../node_modules/.bin/esbuild" entry.tsx --bundle --format=iife \
  --jsx=automatic --outfile=bundle.js --log-level=warning --define:process.env.NODE_ENV='"production"'
trap 'kill $SRV 2>/dev/null; rm -f bundle.js' EXIT
python3 -m http.server "${PORT:-8782}" --bind 127.0.0.1 >/dev/null 2>&1 & SRV=$!
sleep 1
node drive.cjs

#!/bin/sh
# Headless DOM dump after JS runs (read results that a page writes into the DOM).
# Usage: dev/dump.sh URL [WAIT_MS]
URL="$1"; WAIT="${2:-8000}"
PROFILE=$(mktemp -d)
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu-sandbox \
  --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist \
  --user-data-dir="$PROFILE" --virtual-time-budget="$WAIT" --dump-dom "$URL" 2>/dev/null
rm -rf "$PROFILE"

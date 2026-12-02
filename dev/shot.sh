#!/bin/sh
# Headless screenshot with WebGL. Usage: dev/shot.sh URL OUT.png [WIDTH HEIGHT] [WAIT_MS]
URL="$1"; OUT="$2"; W="${3:-1280}"; H="${4:-800}"; WAIT="${5:-6000}"
PROFILE=$(mktemp -d)
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu-sandbox \
  --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist \
  --user-data-dir="$PROFILE" --hide-scrollbars --window-size="$W,$H" \
  --virtual-time-budget="$WAIT" --screenshot="$OUT" "$URL" 2>/dev/null
rm -rf "$PROFILE"
ls -la "$OUT"

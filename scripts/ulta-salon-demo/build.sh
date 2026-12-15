#!/usr/bin/env bash
# Rebuild app/public/verticals/ulta-salon-app from a COG-GTM/cogbeauty-app checkout
# (any ref, e.g. PR #6 head) plus this folder's static demo mode.
# Usage: scripts/ulta-salon-demo/build.sh <path-to-cogbeauty-app>
set -euo pipefail
SRC=$(cd "${1:?usage: build.sh <path-to-cogbeauty-app>}" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$HERE/../../app/public/verticals/ulta-salon-app"
trap 'rm -rf "$SRC/web/.demo"' EXIT
rm -rf "$SRC/web/.demo" && mkdir "$SRC/web/.demo"
cp "$HERE"/vite.config.js "$HERE"/slotAlerts.js "$HERE"/demo.jsx "$HERE"/demo.css "$SRC/web/.demo/"
cd "$SRC/web"
[ -d node_modules ] || npm ci
OUT_DIR="$SRC/web/.demo/dist" npx vite build --config .demo/vite.config.js
find "$OUT" -mindepth 1 ! -name README.md -delete
cp -r "$SRC/web/.demo/dist/." "$OUT/"
echo "Built $(git -C "$SRC" rev-parse --short HEAD) into $OUT"

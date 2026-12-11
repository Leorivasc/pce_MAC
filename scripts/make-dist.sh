#!/bin/bash
# Assembles the static files the page needs into dist/, ready to copy to a web server.
#
# Usage:  scripts/make-dist.sh            (requires scripts/build-core.sh to have been run)
#         PCE_MAC_DIST_DIR=/some/dir scripts/make-dist.sh   (another output folder; tests)
# Result: dist/ with the same relative layout the page expects:
#           web/                      the page (index.html, js, css, fonts, icons)
#           build/out/                pce_mac_core.js and pce_mac_core.wasm
#           core/mac_config.js        machine configuration builder
#           index.html                redirect to web/index.html
#           .htaccess                 Apache settings (types, compression, caching)
#           COPYING, NOTICE.md        the license and the notices
#
# No ROM and no system software: they are Apple's copyright. Each visitor loads their own
# ROM in the page. As a safety net the script fails if dist/ holds a file that looks like
# a ROM or a disk image.

set -euo pipefail
PROJECT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$PROJECT_DIR"
DIST=${PCE_MAC_DIST_DIR:-$PROJECT_DIR/dist}

for f in build/out/pce_mac_core.js build/out/pce_mac_core.wasm; do
  [[ -f $f ]] || { echo "ERROR: $f is missing: run scripts/build-core.sh first" >&2; exit 1; }
done

rm -rf "$DIST"
mkdir -p "$DIST/build/out" "$DIST/core"
cp -r web "$DIST/web"
cp build/out/pce_mac_core.js build/out/pce_mac_core.wasm "$DIST/build/out/"
cp core/mac_config.js "$DIST/core/"
cp COPYING NOTICE.md "$DIST/"
cat > "$DIST/index.html" <<'HTML'
<!doctype html>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0; url=web/index.html">
<title>pce_MAC</title>
<a href="web/index.html">pce_MAC</a>
HTML
cp scripts/dist.htaccess "$DIST/.htaccess"

# Never publish Apple's files: ROMs and disk images have no place in the site.
found=$(find "$DIST" -type f \( -iname '*.rom' -o -iname '*.image' -o -iname '*.img' -o -iname '*.dsk' \
  -o -iname '*.dc42' -o -iname '*.raw' -o -iname '*.sit' -o -iname '*.pcemacsnap' \) | sed "s|^$DIST/||")
if [[ -n $found ]]; then
  echo "ERROR: dist/ must not hold ROMs or disk images:" >&2
  echo "$found" >&2
  rm -rf "$DIST"
  exit 1
fi

echo "dist/ ready ($(du -sh "$DIST" | cut -f1)). Copy its contents to the web server's folder."

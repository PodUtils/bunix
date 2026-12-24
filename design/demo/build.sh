#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Build the design as a page that one can click through:   design/demo/build.sh [OUT]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$here/dist}
esb=${ESBUILD:-$here/../node_modules/.bin/esbuild}
rm -rf "$out"
mkdir -p "$out"
"$esb" "demo=$here/demo/demo.ts" --bundle --format=esm --target=chrome137 --minify --legal-comments=eof --outdir="$out" --log-level=warning
"$esb" "stage=$here/src/stage.ts" --bundle --format=esm --target=chrome137 --minify --legal-comments=eof --outdir="$out/scene" --log-level=warning
cat "$here"/css/tokens.css "$here"/css/base.css "$here"/css/setup.css "$here"/css/machine.css "$here"/css/scene.css "$here/demo/demo.css" |
	"$esb" --loader=css --minify --legal-comments=inline >"$out/bunix.css"
node "$here/demo/page.ts" "$out"
cp "$here/mark/icon.svg" "$here"/fonts/*.woff2 "$here/fonts/OFL.txt" "$here"/shots/*.webp "$out/"

#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Build a separate test site from the same WORK and inputs as app/build.sh page.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(cd "${WORK:-$root/app/.work}" && pwd)
modules=$(cd "${NODE_PATH_DIR:-$root/node_modules}" && pwd)
mkdir "${1:?pass a new directory for the test site and its worker}"
trial=$(cd "$1" && pwd)
mkdir "$trial/work" "$trial/site"
cp -RL "$work/page" "$trial/work/"
ln -s "$work/sdk" "$trial/work/sdk"
if [ -d "$work/golden" ]; then ln -s "$work/golden" "$trial/work/golden"; fi
"$modules/.bin/esbuild" "$root/design/site/test/read-worker.ts" --bundle --format=esm \
	--target=chrome137 --platform=browser --minify --legal-comments=eof '--external:node:*' \
	"--alias:unkernel-sdk=$work/sdk/js" --outfile="$trial/work/page/vm-worker.js"
WORK="$trial/work" OUT="$trial/site" NODE_PATH_DIR="$modules" node "$root/app/pack.ts"

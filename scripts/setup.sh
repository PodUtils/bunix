#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Fetch what the build and the tests need. Each input is pinned
# (inputs.lock.json, package-lock.json). It changes nothing outside the
# repository, but for the browser that `chromium` puts into the cache of
# Playwright.
#
#   scripts/setup.sh [npm|unkernel|zig|site|podrelay|podnet|chromium]...   (default: npm unkernel zig podrelay)
#
# Needs Linux on x86-64, git, tar with xz, and Node 24. Load
# `. ./scripts/cloud-env.sh` after it: that file finds these inputs.
# Exit codes: 0 done, 1 a step failed, 2 a checksum is wrong, 64 usage.
set -eu
cd "$(dirname "$0")/.."
[ "$#" -gt 0 ] || set -- npm unkernel zig podrelay
for s in "$@"; do
	case "$s" in
	npm) npm ci --ignore-scripts --no-audit --no-fund ;;
	unkernel | zig | site | podrelay | podnet) node scripts/inputs.mjs get "$s" ;;
	chromium) node node_modules/playwright-core/cli.js install --no-shell chromium ;;
	*) sed -n '3,14s/^# \{0,1\}//p' "$0" >&2; exit 64 ;;
	esac
done

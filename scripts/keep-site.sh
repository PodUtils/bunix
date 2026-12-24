#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Put a tested site and the sources of its binary files into the release
# `content`, where they stay for the machines that are made with it. keep.yml
# does it at GitHub; publish-site.sh does it from a PC when GitHub has no free
# machine. Only files that are not there yet go up.
#
#   scripts/keep-site.sh SITE_DIR RUN COMMIT
#
# It needs gh with a login that can write to releases, and python3.
# Exit codes: 0 all is there, 1 a step failed, 64 usage.
set -eu
[ "$#" = 3 ] && [ -s "$1/site.json" ] || { sed -n '3,12s/^# \{0,1\}//p' "$0" >&2; exit 64; }
site=$(cd "$1" && pwd) run=$2 commit=$3
cd "$(dirname "$0")/.."
repo=${GITHUB_REPOSITORY:-PodUtils/bunix}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
python=python3
command -v python3 >/dev/null 2>&1 && python3 -c '' 2>/dev/null || python=python
# The sources that the commit of the site names, not those of today.
mkdir -p "$tmp/then/scripts" "$tmp/sources"
git show "$commit:inputs.lock.json" >"$tmp/then/inputs.lock.json"
cp scripts/inputs.mjs "$tmp/then/scripts/"
names=$(node -p 'Object.keys(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).release.files).filter((n) => /^(source|config)-[A-Za-z0-9._-]+$|^SOURCES\.md$/.test(n)).join(" ")' "$tmp/then/inputs.lock.json")
# shellcheck disable=SC2086
node "$tmp/then/scripts/inputs.mjs" get $names
cp "$tmp"/then/.work/inputs/* "$tmp/sources/"
gh release view content -R "$repo" >/dev/null 2>&1 ||
	gh release create content -R "$repo" --prerelease --title "The content of the public site" --notes-file deploy/CONTENT.md
# What goes in here is public at once. The sources are public already:
# inputs.mjs compared them with the hashes of the lock file.
"$python" -I scripts/private-names.py --files "$site"
node deploy/keep.mjs "$site" "$tmp/sources" "$run"

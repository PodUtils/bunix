#!/bin/sh
# SPDX-License-Identifier: 0BSD
# The guest settings: each line is one browser session with its own profile.
# Set LOCK to a file that the timed runs of all users of this host share.
set -u
here=$(cd "$(dirname "$0")" && pwd)
run() { flock "${LOCK:?set LOCK}" nice -n 15 timeout 200 node "$here/memory.ts" "$@" || echo "FAILED $1"; rm -rf "$WORK/bench-$1"; }
steps=boot,usr,tmpfs,compact
for spec in ${SPECS:-"256:&zram=1" "256:&zram=1&zswap=1" "384:&zram=1" "384:" "512:&zram=1" "512:"}; do
	mem=${spec%%:*} opts=${spec#*:}
	run "g$mem$(echo "$opts" | tr -cd 'a-z0-9')" "index.html?mem=$mem$opts" "$steps"
done

#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Prepare a system for the checks. The same script runs in each guest and in
# each native root, from the tools disk at /mnt/bench. It is not timed.
#
# The disk has no network behind it: the packages come from the disk.
set -eu
src=/mnt/bench
dst=/root/bench

if [ -f /etc/alpine-release ]; then
	# shellcheck disable=SC2046
	apk add -q --no-network --repositories-file /dev/null -X "$src/pool" $(cat "$src/packages")
else
	# The pool has all that python3 needs. Install what is not there.
	set --
	for deb in "$src/pool/$(uname -m)"/*.deb; do
		name=${deb##*/}
		dpkg-query -W -f '${Status}' "${name%%_*}" 2>/dev/null | grep -q 'ok installed' || set -- "$@" "$deb"
	done
	export DEBIAN_FRONTEND=noninteractive
	# dpkg does not order the packages by Pre-Depends: each pass can leave
	# some for the next one. The last pass shows its errors.
	dpkg -i "$@" >/dev/null 2>&1 || dpkg -i "$@" >/dev/null 2>&1 || dpkg -i "$@" >/dev/null
fi

mkdir -p "$dst"
cp "$src/bin/$(uname -m)"/* "$dst/"
cp "$src"/inputs/*.txt "$dst/"
tar -xf "$src/inputs/tree.tar" -C "$dst"
[ ! -d "$src/build17" ] || cp -r "$src/build17" "$dst/"
cd "$dst"
sha256sum -c "$src/inputs/SHA256" >/dev/null

# The files that the file checks read. Each one is read for the first time in
# the timed run.
./fbench write seq.dat 64 >/dev/null
./fbench write rand.dat 64 >/dev/null
./fbench write sync.dat 16 >/dev/null

[ ! -d build17 ] || gcc --version | head -n 1

# Python writes its cache files now, not in the first timed run.
python3 -c 'import json, ssl, asyncio'
sync
echo prepared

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
	# The pool has all that the packages need. Install what is not there, or
	# what is older.
	set --
	for deb in "$src/pool/$(uname -m)"/*.deb; do
		name=${deb##*/}
		new=${name#*_}
		old=$(dpkg-query -W -f '${db:Status-Abbrev}${Version}' "${name%%_*}" 2>/dev/null || true)
		case $old in
		ii*) dpkg --compare-versions "${old#ii }" ge "$(echo "${new%_*}" | sed 's/%3a/:/g')" || set -- "$@" "$deb" ;;
		*) set -- "$@" "$deb" ;;
		esac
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

# The files of the set "work".
if [ -d "$src/work" ]; then
	w=/root/work
	mkdir -p $w
	cp -r "$src"/work/common/* "$src/work/$(uname -m)/repo" $w/
	tar -xzf $w/tree.tar.gz -C $w && rm $w/tree.tar.gz
	tar -xJf "$src/work/$(uname -m)/node.tar.xz" -C /usr/local --strip-components=1 --no-same-owner
	echo "deb [trusted=yes] file:$w/repo ./" >$w/repo.list
	git config --global --add safe.directory '*'
	node --version && npm --version && gcc --version | head -n 1 && git --version
fi

[ ! -d build17 ] || gcc --version | head -n 1

# Python writes its cache files now, not in the first timed run.
python3 -c 'import json, ssl, asyncio'
sync
echo prepared

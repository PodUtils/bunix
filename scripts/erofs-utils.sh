#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Build erofs-utils into DIR, from a pinned source: DIR/fsck/fsck.erofs. The one
# of Ubuntu is older, and version 1.9 unpacks some files wrong.
#
#   scripts/erofs-utils.sh DIR
#
# Needs autoconf automake libtool pkg-config make gcc and the headers of zstd
# and uuid. Exit codes: 0 it is there, 1 it does not build, 2 a wrong checksum.
set -euo pipefail
EROFS_URL=https://github.com/erofs/erofs-utils/archive/refs/tags/v1.9.4.tar.gz
EROFS_SHA256=7d135aa2550326a5acf20f53c518aea5a8900015ce50700044e40f818c31dd80
d=$1
[ ! -x "$d/fsck/fsck.erofs" ] || exit 0
rm -rf "$d" && mkdir -p "$d"
curl -fsSL --retry 3 -o "$d.tar.gz" "$EROFS_URL"
echo "$EROFS_SHA256  $d.tar.gz" | sha256sum -c --quiet || exit 2
tar -xzf "$d.tar.gz" -C "$d" --strip-components=1
(cd "$d" && ./autogen.sh && ./configure --with-libzstd --disable-fuse && make -j"$(nproc)") >"$d.log" 2>&1 || { tail -20 "$d.log" >&2; exit 1; }

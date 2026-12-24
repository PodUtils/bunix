#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Make the look of the desktop: the pictures, the themes, the fonts and the
# program with the taskbar, the start menu and the wallpaper. OUT gets a tree
# that lies over the files of the feature "desktop" (desktop/build.sh features).
#
#   make.sh OUT
#
#   SYSTEM   debian (default), ubuntu, arch or alpine: its colours and its mark
#   DOUBLE   1: pictures for 192 dpi too. The image does not have them
#   SOURCES  a directory that keeps the checkouts of the icon sets for the next time
# It needs docker, a network, and about 4 GB and 5 minutes the first time. All
# sources have a commit or a sum (build/inside.sh, build/Dockerfile).
set -eu
here=$(cd "$(dirname "$0")" && pwd) design=$(cd "$(dirname "$0")/../../../design" && pwd)
[ $# = 1 ] || { sed -n '3,15s/^# \{0,1\}//p' "$0" >&2; exit 64; }
rm -rf "$1" && mkdir -p "$1" "${SOURCES:=$1.sources}"
out=$(cd "$1" && pwd) src=$(cd "$SOURCES" && pwd)
docker build -q -t bunix-look-make -f "$here/build/Dockerfile" "$here/build" >/dev/null
docker run --rm -e "SYSTEM=${SYSTEM:-debian}" -e "DOUBLE=${DOUBLE:-}" -e "OWNER=$(id -u):$(id -g)" -e "FONT_SHA256=5a455d1cfa099b601ab70751bb9673e8fe1854dc4500c80e1a220d0d75e31745" \
	-v "$here:/look:ro" -v "$design:/design:ro" -v "$src:/src" -v "$out:/out" bunix-look-make bash /look/build/inside.sh

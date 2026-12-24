#!/bin/bash
# SPDX-License-Identifier: 0BSD
# r1.sh MODE SCALE NAME... : one run of the small desktop, and a sheet of it (in look-dev)
m=$1 s=$2; shift 2; mkdir -p /look/parts2
timeout 300 bash /look/src/test/parts2.sh debian $m $s "$@" > /look/parts2/$m-$s.log 2>&1; cat /look/parts2/$m-$s.log
cd /look/parts2 || exit 1; f=""; for n in whole "$@"; do [ -e debian-$m-${s}x-$n.png ] && f="$f debian-$m-${s}x-$n.png"; done
montage $f -tile 2x -geometry +20+20 -background "#c9b48e" -quality 86 /look/pics/p2-$m-$s.jpg; sync; touch /look/parts2/$m-$s.done

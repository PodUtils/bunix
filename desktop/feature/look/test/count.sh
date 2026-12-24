#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# count.sh OLD NEW : instructions of the guest for the desktop, old and new (in look-count, /arm is the root of arm64)
#   OLD, NEW   directories with files that go over the root, as FILES of start.ts
# Each program runs under qemu that counts. The screen is an arm64 Xvfb, counted too.
OLD=$1 NEW=$2; SIZE=${SIZE:-1366x650}; A=/arm; C=/tmp/c; mkdir -p $C /tmp/.X11-unix /home/user
q() { # NAME COMMAND... : start a counted program
  local n=$1 p=$2; shift 2; env -i COUNT=$C/$n PATH=/usr/local/bin:/usr/bin:/bin HOME=/home/user USER=user DISPLAY=:9 LANG=C.UTF-8 $WM NO_AT_BRIDGE=1 GTK_A11Y=none GTK_OVERLAY_SCROLLING=0 qemu-aarch64 -L $A -plugin /count.so $A$p "$@" >/tmp/$n.log 2>&1 & }
n() { od -A n -t u8 $C/$1 2>/dev/null | tr -d ' \n' | grep . || echo 0; }
calm() { local a b; a=$(n $1); while sleep 1.5; b=$(n $1); [ $((b - a)) -gt ${2:-400000} ]; do a=$b; done; }
m() { awk -v a=$1 'BEGIN{printf "%.1f", a/1e6}'; }
rss() { awk '/^Rss/{r=$2}/^Private_Dirty/{d=$2}END{print r, d}' /proc/$1/smaps_rollup 2>/dev/null; }
once() { # TAG DIRECTORY SHELL?
  rm -rf $C/* /home/user/.[a-z]* /tmp/.X9-lock /tmp/.X11-unix/X9; cp -a $2/. $A/; [ ! -d $2/usr/share ] || cp -a $2/usr/share/. /usr/share/; cp -a $2/etc/. /etc/; env -i PATH=/usr/local/bin:/usr/bin qemu-aarch64 -L $A $A/usr/bin/fc-cache -s >/tmp/fc.log 2>&1; tail -2 /tmp/fc.log
  q x$1 /usr/bin/Xvfb :9 -screen 0 ${SIZE}x24 -nolisten tcp; local px=$!; sleep 3; calm x$1; local x0=$(n x$1)
  WM="$4" q w$1 /usr/bin/icewm; local pw=$!; calm w$1; if [ "$3" = 1 ]; then q s$1 /usr/bin/web-desktop-shell run; calm s$1; fi; calm w$1; calm x$1
  local x1=$(n x$1) w=$(n w$1) s=$(n s$1)
  echo "$1: X $(m $((x1-x0))) + icewm $(m $w) + shell $(m $s) = $(m $((x1-x0+w+s))) M instructions until quiet"
  if [ "$3" = 1 ]; then pkill_shell=$(pgrep -f "web-desktop-shell run" | tail -1); a=$(n s$1); xa=$(n x$1); kill -USR1 $pkill_shell; sleep 1; calm s$1; calm x$1; echo "$1: open the start menu: shell $(m $(($(n s$1)-a))) + X $(m $(($(n x$1)-xa))) M"; a=$(n s$1); xa=$(n x$1); kill -USR1 $pkill_shell; sleep 1; calm s$1; calm x$1; echo "$1: open it and close it: close $(m $(($(n s$1)-a))) + X $(m $(($(n x$1)-xa))) M"; fi
  a=$(n s$1); b=$(n w$1); c=$(n x$1); sleep ${QUIET:-65}; echo "$1: ${QUIET:-65} s quiet: shell $(($(n s$1)-a)), icewm $(($(n w$1)-b)), X $(($(n x$1)-c)) instructions"
  for p in "/usr/bin/icewm" "web-desktop-shell run"; do pkill -TERM -f "count.so /arm$p" ; done; pkill -TERM -f "/arm/usr/bin/icewm"; sleep 2; for f in w$1 s$1; do [ -s $C/$f.hot ] && { echo "== $f"; python3 /look/src/test/hot.py $C/$f $A; }; done; kill $px; sleep 1
}
[ -n "$ONLY" ] || once old $OLD 0; once new $NEW 1 'XCOMPOSEFILE=/dev/null FONTCONFIG_FILE=/usr/share/bunix/look/fonts.conf'; sync

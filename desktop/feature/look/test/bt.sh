#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# bt.sh CHECK... : the behaviour test with memory checks (as root in a container of look-fx)
id user >/dev/null 2>&1 || useradd -m user; cp -r /look/native/out-2x/usr/share/. /usr/share/; mkdir -p /usr/share/bunix/look/wall; cp /look/src/files/usr/share/bunix/look/* /usr/share/bunix/look/; cp /look/src/files/etc/X11/icewm/* /etc/X11/icewm/; fc-cache -f
cd /look/src/shell && gcc -O1 -Wall -Wextra -fsanitize=address,undefined -g -o /tmp/shell *.c $(pkg-config --cflags --libs x11 freetype2) -lm && chmod 755 /tmp/shell
[ -e /usr/share/bunix/look/wall/debian-light.bwa ] || { python3 /look/src/build/layers.py debian light /tmp/l.png 1920 1200; for m in light dark; do python3 /look/src/build/wall.py /tmp/l.png /usr/share/bunix/look/wall/debian-$m.bwa $m; done; }
HOME=/home/user timeout 280 setpriv --reuid=user --regid=user --init-groups python3 /look/src/test/behave.py /tmp/shell "$@"

#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# files.sh : FILES for start.ts and count.sh: what a light desktop at 96 dpi reads (in look-cross, as root)
set -e; F=/look/native/arm; O=/look/native/out; rm -rf $F; L=usr/share/bunix/look
mkdir -p $F/usr/{bin,share/{bunix/look/{light,dark,programs,wall},icewm/themes,themes,icons,fonts/truetype/bunix},lib/systemd/user/web-desktop.target.wants} $F/var/lib/podos
(cd /look/src/shell; aarch64-linux-gnu-gcc -O2 -Wall -Wextra -o $F/usr/bin/web-desktop-shell *.c -I/usr/include/freetype2 -lX11 -lfreetype -lm; aarch64-linux-gnu-strip $F/usr/bin/web-desktop-shell)
cp -r /look/src/files/. $F/; ln -sf ../web-desktop-shell.service $F/usr/lib/systemd/user/web-desktop.target.wants/
cp $O/$L/light/{shell.conf,lxterminal.conf,icons-96.bico} $F/$L/light/; cp $O/$L/dark/{shell.conf,lxterminal.conf} $F/$L/dark/; cp $O/$L/programs/tela-96.bico $F/$L/programs/; cp $O/$L/wall/debian-light.bwa $F/$L/wall/
cp -r $O/usr/share/icewm/themes/bunix-light-96 $F/usr/share/icewm/themes/; cp -r $O/usr/share/themes/bunix-light $F/usr/share/themes/; cp $O/usr/share/fonts/truetype/bunix/* $F/usr/share/fonts/truetype/bunix/
cp -r $O/usr/share/icons/bunix-light $F/usr/share/icons/; gtk-update-icon-cache -q -f $F/usr/share/icons/bunix-light
sed 's/|/\t/g' /look/src/test/web-programs.txt | sort -t$'\t' -k2,2f > $F/var/lib/podos/web-programs
du -sh $F $F/usr/share/icons; cd $F; tar czf ../arm.tgz .; ls -la ../arm.tgz; sync

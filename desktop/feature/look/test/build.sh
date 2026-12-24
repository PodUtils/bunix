#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# build.sh : everything of the look into /look/native/out, and the shell for amd64 (in look-dev)
set -e; N=/look/native; A=/look/assets; cd $N; mkdir -p own hem walls fonts
if [ ! -s own/firefox-esr.png ]; then t=$(mktemp -d); cd $t; apt-get download -qq firefox-esr libreoffice-common 2>/dev/null; for d in *.deb; do dpkg-deb --fsys-tarfile $d | tar x --wildcards './usr/share/icons/hicolor/*' 2>/dev/null || true; done
  cp usr/share/icons/hicolor/128x128/apps/firefox-esr.png $N/own/; for p in writer calc impress draw; do cp usr/share/icons/hicolor/scalable/apps/libreoffice-$p.svg $N/own/; done; cd $N; rm -rf $t; fi
cp hem-*.png hem/; cp $A/font-atkinson/{an-400.ttf,an-600.ttf,OFL.txt} fonts/
sed 's/|/\t/g' web-programs.txt | sort -t$'\t' -k2,2f > web-programs
rm -rf out; SYSTEM=${SYSTEM:-debian} TOKENS=$N/tokens.json MARK=$N/mark HEM=$N/hem PAPIRUS=$A/_git/papirus-icon-theme LUCIDE=$A/_git/lucide FONTS=$N/fonts PROGRAMS=$N/programs.txt ICONS=$A/_git OWN=$N/own PYTHONDONTWRITEBYTECODE=1 python3 /look/src/build/make.py $N/out
cp /look/src/files/usr/share/bunix/look/{shell.conf,walls.txt} out/usr/share/bunix/look/
(cd /look/src/shell && gcc -O2 -Wall -Wextra -o $N/web-desktop-shell *.c $(pkg-config --cflags --libs x11 freetype2) -lm)

sync

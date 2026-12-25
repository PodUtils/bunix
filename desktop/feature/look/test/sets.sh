#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# sets.sh : the pictures for the lead: both modes, one filled window, both file managers, each set of icons (in look-dev)
cd /look/native; rm -f /look/pics/2-* /look/native/sets.done
FM=thunar TAG=dark bash shot.sh dark 73 > /tmp/t3.log 2>&1; FM=thunar TAG=light bash shot.sh light 72 > /tmp/t2.log 2>&1; FM=pcmanfm TAG=pcmanfm bash shot.sh light 74 > /tmp/t4.log 2>&1
cd /look/pics; for f in 2-*.png; do convert $f -quality 88 ${f%.png}.jpg; done; montage 2-light-menu.png 2-dark-menu.png 2-light-windows.png 2-dark-windows.png 2-light-max.png 2-dark-max.png -tile 2x3 -geometry +6+6 -background "#777" -quality 84 2-sheet.jpg; sync; touch /look/native/pics.done
cd /look/native; for s in tela numix disc fluent; do TAG=set-$s bash shot.sh light 61 96 1366x650 "icons $s" >/dev/null 2>&1; done
cd /look/pics; montage 2-set-tela-iconstela-menu.png 2-set-numix-iconsnumix-menu.png 2-set-disc-iconsdisc-menu.png 2-set-fluent-iconsfluent-menu.png -tile 2x2 -geometry +6+6 -background "#777" -quality 86 2-sets.jpg; sync; touch /look/native/sets.done

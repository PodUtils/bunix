#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# set.sh : pictures of the settings window, in Xvfb
if [ $(id -u) = 0 ]; then N=/look/native; rm -rf /usr/share/bunix; cp -r $N/out/usr/share/. /usr/share/; cp $N/web-programs /var/lib/podos/web-programs; exec setpriv --reuid=user --regid=user --init-groups env -i PATH=$PATH bash $0 "$@"; fi
export DISPLAY=:66 HOME=/home/user/66/user LANG=C.UTF-8 TZ=Asia/Kathmandu USER=user; rm -rf $HOME; mkdir -p $HOME/.config/{bunix,icewm}; cd $HOME
Xvfb :66 -screen 0 1366x650x24 -nolisten tcp >/dev/null 2>&1 & x=$!; sleep 1.5
printf 'ShowTaskBar=0\nWin95Keys=0\nHideBordersMaximized=1\n' > $HOME/.config/icewm/preferences; printf 'Theme="bunix-light-96/default.theme"\n' > $HOME/.config/icewm/theme
XDG_CONFIG_HOME=$HOME/.config icewm > /tmp/icewm-66.log 2>&1 & w=$!; sleep 1.5
/look/native/web-desktop-shell run 2>/tmp/shell-66.log & s=$!; sleep 1
for p in look wallpaper taskbar size mouse keyboard; do /look/native/web-desktop-shell settings $p 2>>/tmp/shell-66.log & q=$!; sleep 1; import -window root /look/pics/3-set-$p.png; [ $p = look ] && { xdotool mousemove 870 230 click 1; sleep 3; import -window root /look/pics/3-set-dark.png; cat $HOME/.config/bunix/look.conf $HOME/.config/icewm/theme; xdotool mousemove 560 230 click 1; sleep 2.5; }; kill $q; sleep .3; done
cat /tmp/shell-66.log; tail -3 /tmp/icewm-66.log; kill $s $w $x; wait 2>/dev/null; true

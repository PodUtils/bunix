#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# shot.sh MODE DISPLAY [DPI] [WxH] [USER SETTINGS LINE] : pictures of the look in Xvfb, as the user user of the container
if [ $(id -u) = 0 ]; then id user >/dev/null 2>&1 || useradd -m user; mkdir -p /look/pics /var/lib/podos; chmod 777 /look/pics; N=/look/native
  cp -r $N/out/usr/share/. /usr/share/; cp $N/web-programs /var/lib/podos/web-programs; [ -e /usr/share/icons/bunix-light ] || for m in light dark; do mkdir -p /usr/share/icons/bunix-$m; printf '[Icon Theme]\nName=bunix\nInherits=Papirus%s\nDirectories=\n' $([ $m = dark ] && echo -Dark) > /usr/share/icons/bunix-$m/index.theme; done
  ln -sfn /look/assets/_git/papirus-icon-theme/Papirus /usr/share/icons/Papirus; ln -sfn /look/assets/_git/papirus-icon-theme/Papirus-Dark /usr/share/icons/Papirus-Dark
  exec setpriv --reuid=user --regid=user --init-groups env -i PATH=$PATH TAG=$TAG FM=$FM bash $0 "$@"; fi
mode=$1 n=$2 dpi=${3:-96} size=${4:-1366x650} extra=$5; tag=${TAG:-$mode-$dpi}; [ -z "$extra" ] || tag=$tag-${extra// /}
mkdir -p /home/user/$n; export DISPLAY=:$n HOME=/home/user/$n/user NO_AT_BRIDGE=1 GTK_A11Y=none LANG=C.UTF-8 TZ=Asia/Kathmandu USER=user
rm -rf $HOME; mkdir -p $HOME/.config/{gtk-3.0,pcmanfm/default,lxterminal,bunix,icewm} $HOME/.local/share $HOME/{Documents,Downloads,Music,Pictures,Videos,Desktop,Projects}
printf 'dark %d\n%s\n' $([ $mode = dark ] && echo 1 || echo 0) "$extra" > $HOME/.config/bunix/look.conf
printf '[Settings]\ngtk-theme-name=bunix-%s\ngtk-icon-theme-name=bunix-%s\ngtk-font-name=Atkinson Hyperlegible Next 10.5\ngtk-xft-antialias=1\ngtk-xft-hinting=1\ngtk-xft-hintstyle=hintslight\ngtk-xft-rgba=none\ngtk-enable-animations=0\ngtk-overlay-scrolling=0\ngtk-xft-dpi=%d\n' $mode $mode $((dpi*1024)) > $HOME/.config/gtk-3.0/settings.ini
printf '[ui]\nalways_show_tabs=0\nwin_width=820\nwin_height=520\nsplitter_pos=180\nshow_hidden=0\nview_mode=icon\ntoolbar=navigation;home;\nshow_statusbar=1\npathbar_mode_buttons=1\n' > $HOME/.config/pcmanfm/default/pcmanfm.conf
python3 - $mode > $HOME/.config/lxterminal/lxterminal.conf <<P
import json,sys
t=json.load(open("/look/native/tokens.json"))["terminal"][sys.argv[1]]
print("[general]\nfontname=JetBrains Mono 11\nbgcolor=%s\nfgcolor=%s\nhidemenubar=true\nhidescrollbar=true\ncolor_preset=Custom"%(t["background"],t["foreground"]))
for i,c in enumerate(t["colors"]): print("palette_color_%d=%s"%(i,c))
P
echo "Shopping list" > $HOME/notes.txt; cp /look/native/w-hills.jpg $HOME/Pictures/valley.jpg; : > "$HOME/Documents/Budget 2027.ods"; : > "$HOME/Documents/Letter to the school.odt"; : > $HOME/Downloads/manual.pdf
printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\nXDG_DOCUMENTS_DIR="$HOME/Documents"\nXDG_MUSIC_DIR="$HOME/Music"\nXDG_PICTURES_DIR="$HOME/Pictures"\nXDG_VIDEOS_DIR="$HOME/Videos"\nXDG_DESKTOP_DIR="$HOME/Desktop"\n' > $HOME/.config/user-dirs.dirs
i=0; for f in "Documents/Letter%20to%20the%20school.odt" "Downloads/manual.pdf" "Documents/Budget%202027.ods" "Pictures/valley.jpg" "notes.txt"; do i=$((i+1)); echo "  <bookmark href=\"file://$HOME/$f\" added=\"2026-12-23T0$i:00:00Z\" modified=\"2026-12-23T0$i:00:00Z\" visited=\"2026-12-23T0$i:00:00Z\">"; done > $HOME/.local/share/recently-used.xbel
echo "PS1='\[\e[32m\]user@bunix\[\e[0m\]:\[\e[34m\]\w\[\e[0m\]\$ '; alias ls='ls --color'" > $HOME/.bashrc; ln -sf .bashrc $HOME/.bash_profile
printf 'Theme="bunix-%s-%s/default.theme"\n' $mode $dpi > $HOME/.config/icewm/theme
printf 'ShowTaskBar=0\nClickToFocus=1\nFocusOnMap=1\nOpaqueMove=1\nSmartPlacement=1\nWin95Keys=0\nQuickSwitchVertical=0\nQuickSwitchHugeIcon=1\nWorkspaceNames=" 1 "\nSnapMove=1\n' > $HOME/.config/icewm/preferences
Xvfb :$n -screen 0 ${size}x24 -nolisten tcp >/dev/null 2>&1 & x=$!; sleep 1; echo "Xft.dpi: $dpi" | xrdb -merge
XDG_CONFIG_HOME=$HOME/.config ICEWM_PRIVCFG=$HOME/.config/icewm icewm > /tmp/icewm-$tag.log 2>&1 & w=$!; sleep 1
/look/native/web-desktop-shell run & s=$!; sleep 1
cd $HOME; if [ "${FM:-pcmanfm}" = thunar ]; then mkdir -p .config/xfce4/xfconf/xfce-perchannel-xml; cat > .config/xfce4/xfconf/xfce-perchannel-xml/thunar.xml <<X
<?xml version="1.0" encoding="UTF-8"?>
<channel name="thunar" version="1.0"><property name="last-menubar-visible" type="bool" value="false"/><property name="last-view" type="string" value="ThunarIconView"/><property name="last-separator-position" type="int" value="180"/><property name="last-icon-view-zoom-level" type="string" value="THUNAR_ZOOM_LEVEL_100_PERCENT"/><property name="misc-date-style" type="string" value="THUNAR_DATE_STYLE_SIMPLE"/><property name="misc-full-path-in-tab-title" type="bool" value="false"/></channel>
X
fi
dbus-run-session -- bash -c "${FM:-pcmanfm} $HOME & sleep 2; SHELL=/bin/bash lxterminal --title=Terminal --geometry=70x16 & sleep 2; mousepad notes.txt & sleep 60" >/dev/null 2>&1 & d=$!
for i in $(seq 60); do [ $(wmctrl -lx 2>/dev/null | grep -c -i -E "pcmanfm|thunar|lxterminal|mousepad") -ge 3 ] && break; sleep .5; done; sleep 1
id() { wmctrl -lx | awk -v c="$1" 'tolower($3) ~ c { print $1; exit }'; }
f=$(id ${FM:-pcmanfm}) l=$(id lxterminal) m=$(id mousepad); W=${size%x*} H=${size#*x}
wmctrl -i -r $f -e 0,$((W*14/100)),$((H*5/100)),$((W*60/100)),$((H*74/100)); wmctrl -i -r $l -e 0,$((W*48/100)),$((H*36/100)),$((W*48/100)),$((H*48/100)); xdotool windowminimize $m; sleep .5; wmctrl -i -a $l; sleep .7
xdotool type 'ls -l /usr | head -6'; xdotool key Return; sleep 1
import -window root /look/pics/2-$tag-windows.png
wmctrl -i -a $f; sleep .3; wmctrl -i -r $f -b add,maximized_vert,maximized_horz; sleep 1; import -window root /look/pics/2-$tag-max.png
xdotool windowminimize $f; xdotool windowminimize $l; sleep .7; import -window root /look/pics/2-$tag-desktop.png; kill -USR1 $s; sleep .7
sleep .2; xdotool mousemove $((W/2 - 100*dpi/96)) $((H - 330*dpi/96)); sleep .5
import -window root /look/pics/2-$tag-menu.png
xdotool type 'pic'; sleep .5; import -window root /look/pics/2-$tag-search.png; xdotool key Escape Escape; sleep .3
xdotool mousemove $((W/2)) $((H/3)) click 3; sleep .5; xdotool mousemove_relative 60 90; sleep .3; import -window root /look/pics/2-$tag-right.png; xdotool key Escape
kill $d $s $w $x; wait 2>/dev/null; true

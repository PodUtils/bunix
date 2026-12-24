#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# parts.sh SYSTEM MODE [NAME...] : prepares the user and the look, then parts.py (as root in the container of Dockerfile.apps)
# The look of SYSTEM must be built in /look/native/out-SYSTEM. Pictures go to /look/parts.
set -e; N=/look/native; T=/look/src/test; sys=$1 mode=$2; shift 2; H=/home/user; export PYTHONDONTWRITEBYTECODE=1
id user >/dev/null 2>&1 || useradd -m -s /bin/bash user; pkill -u user 2>/dev/null || true; sleep .5; rm -rf $H /tmp/run-user /tmp/.X80-lock /usr/share/bunix /usr/share/icons/bunix-* /usr/share/themes/bunix-*; mkdir -p $H /tmp/run-user /var/lib/podos /look/parts /etc/xdg
cp -r $N/out-$sys/usr/share/. /usr/share/; cp -r /look/src/files/etc/xdg/. /etc/xdg/; cp /look/src/files/etc/X11/icewm/preferences /etc/X11/icewm/preferences; printf 'Theme="bunix-%s-96/default.theme"\n' $mode > /etc/X11/icewm/theme
cp $N/web-programs /var/lib/podos/; install -m 755 $N/web-desktop-shell /usr/bin/; cp /look/assets/font-jetbrains-mono/*.ttf /usr/share/fonts/truetype/ 2>/dev/null || true; fc-cache -f; for t in light dark; do gtk-update-icon-cache -q -f /usr/share/icons/bunix-$t; done
grep -q garden.example /etc/hosts || echo "127.0.0.1 garden.example" >> /etc/hosts
mkdir -p $N/data; cd $N/data; export HOME=/tmp
[ -s valley.png ] || python3 /look/src/build/layers.py debian light valley.png 1920 1200
[ -s valley.mp4 ] || ffmpeg -loglevel error -y -loop 1 -i valley.png -vf "zoompan=z='1+0.0008*on':d=250:s=1280x720" -t 10 -pix_fmt yuv420p valley.mp4
[ -s letter.odt ] || { cp $T/data/letter.html .; soffice --headless --convert-to odt:writer8 --infilter='HTML (StarWriter)' letter.html >/dev/null; }
[ -s budget.ods ] || soffice --headless --convert-to ods --infilter='CSV:44,34,76,1,,0,false,true,false,false,false,-1' $T/data/budget.csv >/dev/null
cd /
if [ ! -s $N/data/letter.odt ]; then (cd $N/data; cp $T/data/letter.html .; HOME=/tmp soffice --headless --convert-to odt:writer8 --infilter='HTML (StarWriter)' letter.html; HOME=/tmp soffice --headless --convert-to ods --infilter='CSV:44,34,76,1,,0,false,true,false,false,false,-1' $T/data/budget.csv; ls -la) >/dev/null; fi
mkdir -p $N/data/www; cp $T/data/garden.html $N/data/www/index.html; cp $N/data/valley.png $N/data/www/; pgrep -f "http.server 80" >/dev/null || (cd $N/data/www && setsid python3 -m http.server 80 >/dev/null 2>&1 &)
mkdir -p $H/{Documents,Downloads,Music,Pictures,Videos,Desktop,Projects} $H/.config/{bunix,gtk-3.0,vlc,geany,xfce4/xfconf} $H/.local/share
cp $N/data/letter.odt "$H/Documents/Letter to the school.odt"; cp $N/data/budget*.ods "$H/Documents/Budget 2027.ods"; cp $N/data/valley.png $H/Pictures/; cp $N/data/valley.mp4 $H/Videos/; cp $T/data/hello.txt $H/Projects/; cp $T/data/notes.txt $H/; cp $N/data/letter.odt "$H/Letter.odt"; cp "$H/Documents/Budget 2027.ods" $H/
printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\nXDG_DOCUMENTS_DIR="$HOME/Documents"\nXDG_MUSIC_DIR="$HOME/Music"\nXDG_PICTURES_DIR="$HOME/Pictures"\nXDG_VIDEOS_DIR="$HOME/Videos"\nXDG_DESKTOP_DIR="$HOME/Desktop"\n' > $H/.config/user-dirs.dirs
i=0; for f in "notes.txt" "Documents/Budget%202027.ods" "Documents/Letter%20to%20the%20school.odt"; do i=$((i+1)); echo "  <bookmark href=\"file://$H/$f\" added=\"2026-12-23T0$i:00:00Z\" modified=\"2026-12-23T0$i:00:00Z\" visited=\"2026-12-23T0$i:00:00Z\">"; done > $H/.local/share/recently-used.xbel
printf 'dark %d\nuser user\nwelcome 0\n' $([ $mode = dark ] && echo 1 || echo 0) > $H/.config/bunix/look.conf
c=$([ $mode = dark ] && echo '38;2;159;196;191' || echo '38;2;31;76;86')
echo "PS1='\[\e[1;32m\]user@bunix\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ '; alias ls='ls --color'" > $H/.bashrc
# A true session: each command runs, and its answer is what this Debian says.
cat > $H/rc-facts <<'R'
. ~/.bashrc; cd; clear
for c in "cat /etc/os-release | head -3" "ls" "cat notes.txt" "date"; do echo -n "${PS1@P}"; echo "$c"; eval "$c"; done
R
{ cat $H/.bashrc; echo "mc -d -S modarin256-defbg; exit"; } > $H/rc-mc; for f in rc-facts rc-mc; do mv $H/$f $H/.$f; done
for t in light dark; do python3 - $t $sys <<P
import sys; from PIL import Image; sys.path.insert(0, "/look/src/build"); import layers
layers.main(sys.argv[2], sys.argv[1], "/usr/share/bunix/look/wall-%s.png" % sys.argv[1], 1600, 1000)
P
done
printf 'P6 1 1 255\n\377\377\377' > /tmp/w.ppm; printf 'P6 1 1 255\n\0\0\0' > /tmp/b.ppm; python3 /look/src/build/wall.py /tmp/w.ppm /tmp/white.bwa $mode; python3 /look/src/build/wall.py /tmp/b.ppm /tmp/black.bwa $mode; python3 /look/src/build/wall.py /usr/share/bunix/look/wall-$mode.png /usr/share/bunix/look/wall/$sys-$mode.bwa $mode 1600x1000
mkdir -p $H/.config/GIMP/3.0; printf "(show-welcome-dialog no)\n(theme \"System\")\n(theme-color-scheme %s)\n(check-updates no)\n(single-window-mode yes)\n" $mode > $H/.config/GIMP/3.0/gimprc; printf "[qt]\nqt-privacy-ask=0\nqt-icon-change=0\n" > $H/.config/vlc/vlcrc
chown -R user:user $H /tmp/run-user; chmod 700 /tmp/run-user; chmod 777 /look/parts; chmod a+r /tmp/*.bwa; cd /; setpriv --reuid=user --regid=user --init-groups python3 $T/parts.py $sys $mode /look/parts "$@"; sync

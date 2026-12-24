#!/bin/bash
# parts2.sh SYSTEM MODE SCALE NAME... : prepares the user and the look, then parts2.py (as root in the container)
set -e; N=/look/native; T=/look/src/test; sys=$1 mode=$2 scale=$3; shift 3; H=/home/user; export PYTHONDONTWRITEBYTECODE=1; dpi=$((96*scale)); O=${PARTS:-/look/parts2}
id user >/dev/null 2>&1 || useradd -m -s /bin/bash user; pkill -u user 2>/dev/null || true; sleep .5; rm -rf $H /tmp/run-user /tmp/.X8*-lock /usr/share/bunix /usr/share/icons/bunix-* /usr/share/themes/bunix-*; mkdir -p $H /tmp/run-user /var/lib/podos $O /etc/xdg
cp -r $N/out-2x/usr/share/. /usr/share/; mkdir -p /usr/share/bunix/look/wall; cp -r /look/src/files/etc/xdg/. /etc/xdg/; cp /look/src/files/etc/X11/icewm/preferences /etc/X11/icewm/preferences; printf 'Theme="bunix-%s-%s/default.theme"\n' $mode $dpi > /etc/X11/icewm/theme
cp $N/web-programs /var/lib/podos/; install -m 755 $N/web-desktop-shell /usr/bin/; cp /look/assets/font-jetbrains-mono/*.ttf /usr/share/fonts/truetype/ 2>/dev/null || true; fc-cache -f; for t in light dark; do gtk-update-icon-cache -q -f /usr/share/icons/bunix-$t; done
grep -q garden.example /etc/hosts || echo "127.0.0.1 garden.example" >> /etc/hosts
mkdir -p $N/data/www; cd $N/data; export HOME=/tmp
[ -s valley.png ] || python3 /look/src/build/layers.py debian light valley.png 1920 1200
if which soffice >/dev/null; then
[ $T/data/letter-short.html -nt letter-short.odt ] && { cp $T/data/letter-short.html .; soffice --headless --convert-to odt:writer8 --infilter='HTML (StarWriter)' letter-short.html >/dev/null; }
[ $T/data/budget-short.csv -nt budget-short.ods ] && soffice --headless --convert-to ods --infilter='CSV:44,34,76,1,,0,false,true,false,false,false,-1' $T/data/budget-short.csv >/dev/null; fi
cp $T/data/small.html $T/data/garden.svg valley.png www/; [ -s ca.pem ] || { openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=photo -keyout ca.key -out ca.pem 2>/dev/null; openssl req -newkey rsa:2048 -nodes -subj /CN=garden.example -keyout s.key -out s.csr 2>/dev/null; printf "subjectAltName=DNS:garden.example" > ext; openssl x509 -req -in s.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 30 -extfile ext -out s.pem 2>/dev/null; }
mkdir -p /etc/firefox-esr/policies /etc/firefox/policies; printf "{"policies":{"Certificates":{"Install":["/look/native/data/ca.pem"]}}}" | tee /etc/firefox-esr/policies/policies.json > /etc/firefox/policies/policies.json; mkdir -p /usr/lib/mozilla/certificates /usr/lib/firefox-esr/distribution; cp ca.pem /usr/lib/mozilla/certificates/photo-ca.pem; chmod a+r /usr/lib/mozilla/certificates/photo-ca.pem; cp /etc/firefox/policies/policies.json /usr/lib/firefox-esr/distribution/
pgrep -f photo-https >/dev/null || (cd www && setsid python3 -c "import http.server,ssl;s=http.server.ThreadingHTTPServer((chr(0)[:0],443),http.server.SimpleHTTPRequestHandler);c=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);c.load_cert_chain(chr(46)+chr(46)+chr(47)+chr(115)+chr(46)+chr(112)+chr(101)+chr(109),chr(46)+chr(46)+chr(47)+chr(115)+chr(46)+chr(107)+chr(101)+chr(121));s.socket=c.wrap_socket(s.socket,server_side=True);s.serve_forever()" photo-https >/dev/null 2>&1 &)
mkdir -p $H/{Documents,Downloads,Music,Pictures,Videos,Projects} $H/.config/{bunix,gtk-3.0,vlc,glib-2.0/settings,libreoffice/4/user} $H/.local/share
cp letter-short.odt $H/Letter.odt 2>/dev/null || true; cp budget-short.ods $H/.budget.ods 2>/dev/null || true; cp valley.png $H/Pictures/; cp valley.mp4 $H/Videos/ 2>/dev/null || true; cp $T/data/hello-short.py $H/Projects/hello.py; cp $T/data/notes.txt $H/
printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\nXDG_DOCUMENTS_DIR="$HOME/Documents"\nXDG_MUSIC_DIR="$HOME/Music"\nXDG_PICTURES_DIR="$HOME/Pictures"\nXDG_VIDEOS_DIR="$HOME/Videos"\nXDG_DESKTOP_DIR="$HOME"\n' > $H/.config/user-dirs.dirs
printf 'dark %d\nuser user\nwelcome 0\n' $([ $mode = dark ] && echo 1 || echo 0) > $H/.config/bunix/look.conf
# The file manager without its side panel and its lowest line.
sed -i 's|</channel>|  <property name="last-side-pane" type="string" value="THUNAR_SIDEPANE_TYPE_HIDDEN_SHORTCUTS"/>\n  <property name="last-statusbar-visible" type="bool" value="false"/>\n</channel>|' /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/thunar.xml
# 48 px, so that all eight names are whole in this width.
sed -i "s/THUNAR_ZOOM_LEVEL_100_PERCENT/THUNAR_ZOOM_LEVEL_75_PERCENT/" /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/thunar.xml
printf '[org/xfce/mousepad/preferences/window]\nmenubar-visible=false\ntoolbar-visible=false\nstatusbar-visible=false\n\n[org/xfce/mousepad/preferences/view]\nshow-line-numbers=true\nuse-default-monospace-font=false\nfont-name='"'JetBrains Mono 10.5'"'\ncolor-scheme='"'%s'"'\n' $([ $mode = dark ] && echo cobalt || echo tango) > $H/.config/glib-2.0/settings/keyfile
item() { echo "<item oor:path=\"$1\"><prop oor:name=\"$2\" oor:op=\"fuse\"><value>$3</value></prop></item>"; }
{ echo '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
item /org.openoffice.Office.UI.ToolbarMode ActiveWriter Single; item /org.openoffice.Office.UI.ToolbarMode ActiveCalc Single
item "/org.openoffice.Office.UI.ToolbarMode/Applications/org.openoffice.Office.UI.ToolbarMode:Application['Writer']" Active Single; item "/org.openoffice.Office.UI.ToolbarMode/Applications/org.openoffice.Office.UI.ToolbarMode:Application['Calc']" Active Single
item /org.openoffice.Office.Writer/Layout/Window HorizontalRuler false; item /org.openoffice.Office.Writer/Layout/Window VerticalRuler false; item /org.openoffice.Office.Writer/Layout/Zoom Value 95; item /org.openoffice.Office.Writer/Layout/Zoom Type 0
item /org.openoffice.Office.Common/Misc FirstRun false; item /org.openoffice.Office.Common/Misc ShowTipOfTheDay false; item /org.openoffice.Setup/Office ooSetupInstCompleted true; item /org.openoffice.Setup/Product ooSetupLastVersion 99.0; item /org.openoffice.Office.Common/Misc PerformFileExtCheck false
echo '</oor:items>'; } > $H/.config/libreoffice/4/user/registrymodifications.xcu
F=$H/.mozilla/firefox/look.default; mkdir -p $F; certutil -N -d sql:$F --empty-password; certutil -A -d sql:$F -n photo -t C,, -i $N/data/ca.pem; printf "[Profile0]\nName=look\nIsRelative=1\nPath=look.default\nDefault=1\n\n[General]\nStartWithLastProfile=1\nVersion=2\n" > $H/.mozilla/firefox/profiles.ini
for p in "datareporting.policy.dataSubmissionEnabled false" "browser.aboutwelcome.enabled false" "toolkit.cosmeticAnimations.enabled false" "browser.tabs.inTitlebar 0" "security.insecure_connection_text.enabled false" "security.insecure_connection_icon.enabled false" "browser.shell.checkDefaultBrowser false" "datareporting.policy.firstRunURL \"\"" "browser.startup.homepage_override.mstone \"ignore\"" "ui.caretBlinkTime 0" "browser.tabs.firefox-view.ui-state.opened false" "sidebar.revamp false" "termsofuse.bypassNotification true"; do echo "user_pref(\"${p%% *}\", ${p#* });"; done > $F/user.js
cat > $H/.rc-short <<'R'
PS1='\[\e[1;32m\]user\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ '; alias ls='ls --color'; cd; clear
for c in "head -1 /etc/os-release" "date" "ls"; do echo -n "${PS1@P}"; echo "$c"; eval "$c"; done
R
sed -i 's|JetBrains Mono 11|JetBrains Mono 10.5|' /usr/share/bunix/look/*/lxterminal.conf
for t in light dark; do python3 - $t $sys $scale <<P
import sys; sys.path.insert(0, "/look/src/build"); import layers
m, s, k = sys.argv[1], sys.argv[2], int(sys.argv[3])
layers.main(s, m, "/usr/share/bunix/look/wall-%s-%dx.png" % (m, k), 800 * k, 500 * k)
P
done
printf 'P6 1 1 255\n\377\377\377' > /tmp/w.ppm; printf 'P6 1 1 255\n\0\0\0' > /tmp/b.ppm; for g in white:w black:b; do python3 /look/src/build/wall.py /tmp/${g#*:}.ppm /tmp/${g%:*}.bwa $mode; done
python3 /look/src/build/wall.py /usr/share/bunix/look/wall-$mode-${scale}x.png /usr/share/bunix/look/wall/$sys-$mode.bwa $mode $((800*scale))x$((500*scale))
chown -R user:user $H /tmp/run-user; chmod 700 /tmp/run-user; chmod 777 $O; chmod a+r /tmp/*.bwa; cd /; HOME=$H setpriv --reuid=user --regid=user --init-groups python3 $T/parts2.py $sys $mode $scale $O "$@"; sync

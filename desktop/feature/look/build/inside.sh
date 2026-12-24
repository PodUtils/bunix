#!/bin/bash
# SPDX-License-Identifier: 0BSD
# The work of make.sh, in its container: /look is this feature, /design the
# design directory, /src a place for the sources, and /out the result.
set -euo pipefail
# The commits of the icon sets, all public.
PAPIRUS_AT=e37bfc3183379430e26bf46769c7e8cd715a8c10
LUCIDE_AT=92e9f3192b35c5ef10375626234e68bf29afde52
TELA_AT=ee3cf47bcb05c3d99a0860b54254d2ff3d1d2c69
NUMIX_AT=6d4a4aad60994e688ab9dc8f021cb4ec86e9e532
FLUENT_AT=c8a244f571ef8fb47812bdc9dbce76546cedce69
W=/tmp/work S=/src L=usr/share/bunix/look
mkdir -p $W/hem $W/own $W/fonts $S
get() { # DIRECTORY REPOSITORY COMMIT
	[ "$(cat "$S/$1/.commit" 2>/dev/null)" != "$3" ] || return 0
	rm -rf "${S:?}/$1" && mkdir -p "$S/$1" && git -C "$S/$1" init -q
	for i in 1 2 3; do git -C "$S/$1" fetch -q --depth 1 "https://github.com/$2.git" "$3" && break; [ $i != 3 ] || exit 1; sleep 10; done
	git -C "$S/$1" -c advice.detachedHead=false checkout -q FETCH_HEAD && echo "$3" >"$S/$1/.commit"
}
get papirus-icon-theme PapirusDevelopmentTeam/papirus-icon-theme $PAPIRUS_AT
get lucide lucide-icons/lucide $LUCIDE_AT
get Tela-circle-icon-theme vinceliuice/Tela-circle-icon-theme $TELA_AT
get numix-icon-theme-circle numixproject/numix-icon-theme-circle $NUMIX_AT
get Fluent-icon-theme vinceliuice/Fluent-icon-theme $FLUENT_AT

# The font of the look, in the two weights that it uses.
G=https://raw.githubusercontent.com/google/fonts/afbb27a87bc4be2b0005e17c144831438e82ab37/ofl/atkinsonhyperlegiblenext
curl -fsSL --retry 3 -o $W/variable.ttf "$G/AtkinsonHyperlegibleNext%5Bwght%5D.ttf"
curl -fsSL --retry 3 -o $W/fonts/OFL.txt "$G/OFL.txt"
echo "$FONT_SHA256  $W/variable.ttf" | sha256sum -c --quiet -
for w in 400 600; do SOURCE_DATE_EPOCH=0 fonttools varLib.instancer $W/variable.ttf wght=$w --no-recalc-timestamp -o $W/fonts/an-$w.ttf >/dev/null 2>&1; done

# Firefox and LibreOffice keep their own pictures, out of their packages.
(cd $W && apt-get -q -o Acquire::Retries=5 download firefox-esr libreoffice-common >/dev/null
for d in *.deb; do dpkg-deb --fsys-tarfile "$d" | tar x --wildcards './usr/share/icons/hicolor/*' 2>/dev/null || true; done
cp usr/share/icons/hicolor/128x128/apps/firefox-esr.png own/
for p in writer calc impress draw; do cp usr/share/icons/hicolor/scalable/apps/libreoffice-$p.svg own/; done)

# The line of threads is off (shell.conf: hem 0), and the pack has a place for it.
for m in light dark; do for n in 3 4 5; do convert -size 512x$n xc:none PNG32:$W/hem/hem-$m-$n.png; done; done

export PYTHONDONTWRITEBYTECODE=1 TOKENS=/design/tokens.json MARK=/design/mark HEM=$W/hem PAPIRUS=$S/papirus-icon-theme LUCIDE=$S/lucide FONTS=$W/fonts PROGRAMS=/look/build/icons.txt ICONS=$S OWN=$W/own
python3 /look/build/make.py /out
cp -r /look/files/. /out/
grep -v '^#' /look/build/programs.txt >/out/$L/programs.txt
# The terminal of the look has this font.
cp /usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-{Regular,Bold}.ttf /out/usr/share/fonts/truetype/bunix/
cp /usr/share/doc/fonts-jetbrains-mono/copyright /out/usr/share/fonts/truetype/bunix/JetBrainsMono.copyright
mkdir -p /out/usr/bin /out/usr/lib/systemd/user/web-desktop.target.wants
ln -sfn ../web-desktop-shell.service /out/usr/lib/systemd/user/web-desktop.target.wants/web-desktop-shell.service
(cd /look/shell && aarch64-linux-gnu-gcc -O2 -Wall -Wextra -Werror -o /out/usr/bin/web-desktop-shell ./*.c -I/usr/include/freetype2 -lX11 -lfreetype -lm)
aarch64-linux-gnu-strip /out/usr/bin/web-desktop-shell
chmod -R u=rwX,go=rX /out && chown -R "$OWNER" /out

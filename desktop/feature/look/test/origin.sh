#!/bin/bash
# SPDX-License-Identifier: 0BSD
# origin.sh : the look and all photographs of the desktop from their sources, in the image of Dockerfile.fx.
#
#   docker run --rm --init --shm-size 1g -v DIR:/look IMAGE bash /look/src/test/origin.sh [all | build | photos | firefox]
#
# DIR/src: desktop/feature/look of this branch. DIR/design: tokens.json and mark/ of design/. DIR/assets/_git: checkouts of
# papirus-icon-theme, lucide and Tela-circle-icon-theme (setup.sh). "firefox": only its photographs that are not right. Photographs: DIR/parts2, sums: DIR/parts2/SHA256SUMS.
set -euo pipefail
N=/look/native A=/look/assets T=/look/src/test what=${1:-all}
export DEBIAN_FRONTEND=noninteractive PYTHONDONTWRITEBYTECODE=1
apt-get -qq update; apt-get -qq install -y --no-install-recommends openssl libnss3-tools fonttools curl ca-certificates >/dev/null
if [ "$what" = all ] || [ "$what" = build ]; then
	mkdir -p $N/hem $A/font-atkinson $A/font-jetbrains-mono; rm -rf $N/mark; cp /look/design/tokens.json $N/; cp -r /look/design/mark $N/mark; cp $T/programs.txt $T/web-programs.txt $N/
	# The colours with this name are not shown (shell.conf: hem 0), but the pack has a place for them.
	for m in light dark; do for n in 3 4 5; do convert -size 512x$n xc:none PNG32:$N/hem-$m-$n.png; done; done
	cd $A/font-atkinson; G=https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS:-main}/ofl/atkinsonhyperlegiblenext
	curl -fsSL -o variable.ttf "$G/AtkinsonHyperlegibleNext%5Bwght%5D.ttf"; curl -fsSL -O "$G/OFL.txt"
	for w in 400 600; do fonttools varLib.instancer variable.ttf wght=$w -o an-$w.ttf 2>&1 | tail -1; done
	cd $A/font-jetbrains-mono; curl -fsSL -o /tmp/jb.deb http://archive.ubuntu.com/ubuntu/pool/universe/f/fonts-jetbrains-mono/fonts-jetbrains-mono_2.304+ds-4_all.deb
	rm -rf /tmp/jb; dpkg-deb -x /tmp/jb.deb /tmp/jb; find /tmp/jb \( -name "JetBrainsMono-Regular.ttf" -o -name "JetBrainsMono-Bold.ttf" \) -print0 | xargs -0 -I{} cp {} .
	sha256sum -c - <<-S
	587fe1c01c3c1a8c579edd0d213476b3db625269bd5f43a7ec4ead6826f64557  JetBrainsMono-Bold.ttf
	bb03b32b13f66bb799975d478d3725fbed9101728d46ffda995e87d7847fda2d  JetBrainsMono-Regular.ttf
	S
	cd $N; DOUBLE=1 SYSTEM=debian bash $T/build.sh; rm -rf out-2x; mv out out-2x
fi
if [ "$what" = all ] || [ "$what" = photos ]; then
	rm -rf /look/parts2; mkdir -p /look/parts2 /look/pics
	for m in light dark; do for s in 2 1; do SHAPES=1 bash $T/r1.sh $m $s desktop files terminal writer editor firefox | tail -12; done; done
fi
if [ "$what" != build ]; then
	# Firefox opens now and then with another width. Its window has 508, the least that it takes at 1x.
	wide() { [ "$(identify -format %w /look/parts2/debian-$1-${2}x-firefox.png 2>/dev/null || echo 0)" -ge $((508 * $2)) ]; }
	for m in light dark; do for s in 2 1; do for _ in 1 2 3 4 5; do wide $m $s && break; echo "firefox $m ${s}x again"; SHAPES=1 bash $T/r1.sh $m $s firefox | tail -2; done; wide $m $s || { echo "no Firefox for $m ${s}x"; exit 1; }; done; done
	cd /look/parts2; sha256sum *.png *.json >SHA256SUMS
fi
echo "origin: $what done"

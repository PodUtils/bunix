#!/bin/sh
# SPDX-License-Identifier: 0BSD
# What the desktop package does to files in /etc that the user has changed, in a
# real dpkg with stub files: three updates in a row with a change between them,
# over a layer, and a removal. It needs docker (or podman) and dpkg-deb there.
#
#   sh app/test/desktop-package.sh [CHECKOUT]      CHECKOUT: default the one of this file
set -eu
repo=$(cd "${1:-$(dirname "$0")/../..}" && pwd)
run=$(command -v docker || command -v podman)
exec "$run" run --rm -i -v "$repo:/repo:ro" docker.io/library/debian:trixie sh -s <<'IN'
set -eu
fail=0
check() { if eval "$2" >/dev/null 2>&1; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
A=etc/X11/icewm/preferences B=etc/xdg/pcmanfm/default/pcmanfm.conf C=etc/X11/gone-later
for n in 1 2 3 4 5; do
	f=/tmp/v$n/files
	mkdir -p "$f/usr/share/bunix" "$f/etc/X11/icewm" "$f/etc/xdg/pcmanfm/default"
	echo coreutils >/tmp/v$n/packages.debian
	echo "$n+v$n" >"$f/usr/share/bunix/desktop-version"
	echo "shipped by $n" >"$f/$A"; echo "shipped by $n" >"$f/$B"
	echo "the same in all" >"$f/etc/X11/same"
	[ $n -gt 2 ] || echo "shipped by $n" >"$f/$C"
	sh /repo/desktop/feature/package.sh /tmp/v$n /tmp/v$n.deb "$(dpkg --print-architecture)" >/dev/null
done
mkdir -p /usr/lib/podos /usr/local/bin
for p in /usr/lib/podos/web-desktop /usr/local/bin/systemctl /usr/local/bin/fc-cache; do printf '#!/bin/sh\n' >$p; chmod 755 $p; done
up() { dpkg --force-confold --force-confdef -i /tmp/v$1.deb >/dev/null; }
# Is this line in one of the kept copies of this file?
kept() { cat /var/lib/bunix/replaced/$1* 2>/dev/null | grep -qx "$2"; }

# A Linux whose desktop is a layer: the files are there, and dpkg knows nothing.
cp -R /tmp/v1/files/etc/. /etc/
echo "layer change" >>/$A; echo "layer change" >>/$B
up 1
for f in $A $B; do check "over a layer: the change of $f is kept" "kept $f 'layer change'"; done

n=1
for change in one two three; do
	n=$((n + 1))
	for f in $A $B; do echo "change $change" >>/$f; done
	[ $n != 2 ] || echo "change $change" >>/$C
	up $n
	for f in $A $B; do
		check "update $n: change $change of $f is kept" "kept $f 'change $change'"
		check "update $n: $f is the new one" "[ \"\$(cat /$f)\" = 'shipped by $n' ]"
	done
done
check "a file that a version drops keeps the change" "kept $C 'change one' || grep -qx 'change one' /$C"
check "a file that nobody changed has no copy" "[ ! -e /var/lib/bunix/replaced/etc/X11/same ]"
count=$(find /var/lib/bunix/replaced -type f | wc -l)
up 5
check "an update with no change of the user makes no copy" "[ \$(find /var/lib/bunix/replaced -type f | wc -l) = $count ]"
for f in $A $B; do echo "before the removal" >>/$f; done
dpkg -r bunix-desktop >/dev/null
for f in $A $B; do check "removal: the change of $f is kept" "kept $f 'before the removal'"; done
find /var/lib/bunix/replaced -type f | sort
[ $fail = 0 ] && echo PASS || { echo "FAIL desktop-package"; exit 1; }
IN

#!/bin/sh
# SPDX-License-Identifier: 0BSD
# The desktop as one Debian package, for a Linux that is there already and
# that never gets another layer. It has the files that the layer has too, and
# no others: both come from $OUT/features/desktop (desktop/build.sh features).
#
#   desktop/feature/package.sh FEATURE-DIR OUT.deb [ARCH]      ARCH: arm64 (default)
#
# The packages of Debian that it needs stand in packages.debian. The same files
# give the same bytes. It needs dpkg-deb. Exit codes: 0 done, 1 not the files that it knows, 64 usage.
set -eu
[ -s "${1:-}/packages.debian" ] && [ -d "$1/files/usr" ] && [ -n "${2:-}" ] || { sed -n '7p' "$0" | sed 's/^#   /usage: /' >&2; exit 64; }
from=$1 out=$2 arch=${3:-arm64}
tree=$(mktemp -d)
trap 'rm -rf "$tree"' EXIT
chmod 755 "$tree"
cp -R "$from/files/." "$tree/"
find "$tree" -type d -exec chmod 755 {} +
find "$tree" -type f -exec chmod go-w,a+r {} +
mkdir "$tree/DEBIAN"
needs=$(sed 's/#.*//' "$from/packages.debian" | grep -o '[a-z0-9][a-z0-9.+-]*' | sort -u | paste -sd, | sed 's/,/, /g')
# The version says which files are in it. A newer one is another number.
hash=$(cd "$tree" && find . -path ./DEBIAN -prune -o -type f -print | LC_ALL=C sort | while IFS= read -r f; do sha256sum "$f"; done | sha256sum | cut -c1-12)
cat >"$tree/DEBIAN/control" <<C
Package: bunix-desktop
Version: ${VERSION:-1}+$hash
Architecture: $arch
Maintainer: bunix <https://github.com/PodUtils/bunix>
Installed-Size: $(du -sk --apparent-size "$tree" | cut -f1)
Depends: $needs
Section: x11
Priority: optional
Description: the desktop of bunix
 The taskbar, the look and the programs that show a desktop of this Linux on
 the page. The windows, the menu and the file manager are packages of Debian.
C
# The files that a package of Debian has too, and that are ours in the layer.
# dpkg refuses such a file, so that of Debian goes aside and comes back when
# ours goes. A new one shows itself: the installation fails in its trial.
aside='/etc/xdg/pcmanfm/default/pcmanfm.conf'
for f in $aside; do [ -f "$tree$f" ] || { echo "package: $f is not ours any more" >&2; exit 1; }; done
# Without a list of conffiles: what is ours goes with the package.
cat >"$tree/DEBIAN/preinst" <<C
#!/bin/sh
set -e
for f in $aside; do dpkg-divert --package bunix-desktop --divert "\$f.debian" --rename --add "\$f" >/dev/null; done
C
cat >"$tree/DEBIAN/postrm" <<C
#!/bin/sh
set -e
case \$1 in remove | abort-install | disappear) ;; *) exit 0 ;; esac
for f in $aside; do dpkg-divert --package bunix-desktop --rename --remove "\$f" >/dev/null; done
C
# What the layer build does once (hook.sh), a Linux that runs does here. The
# packages of Debian make their own caches.
cat >"$tree/DEBIAN/postinst" <<'C'
#!/bin/sh
set -e
[ "$1" = configure ] || exit 0
# At once: what is installed after it must come into the menu and the dock.
systemctl enable --now web-desktop-menu.path >/dev/null 2>&1
fc-cache -s
dpkg-query -L bunix-desktop | while IFS= read -r f; do
	case "$f" in /usr/share/icons/bunix-*/index.theme) gtk-update-icon-cache -q -f "${f%/*}" ;; esac
done
/usr/lib/podos/web-desktop menu
C
cat >"$tree/DEBIAN/prerm" <<'C'
#!/bin/sh
set -e
[ "$1" = remove ] || exit 0
systemctl disable --now web-desktop-menu.path >/dev/null 2>&1 || :
rm -f /var/lib/podos/web-menu /var/lib/podos/web-programs
dpkg-query -L bunix-desktop | while IFS= read -r f; do
	case "$f" in /usr/share/icons/bunix-*/index.theme) rm -f "${f%/*}/icon-theme.cache" ;; esac
done
C
chmod 755 "$tree/DEBIAN/preinst" "$tree/DEBIAN/postinst" "$tree/DEBIAN/prerm" "$tree/DEBIAN/postrm"
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}"
find "$tree" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
dpkg-deb --root-owner-group -Zxz -z9 -b "$tree" "$out" >/dev/null
echo "package: $out, $(wc -c <"$out") bytes, $(sha256sum <"$out" | cut -c1-12)"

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
# The version of the files, which the layer has too (desktop/build.sh features).
version=$(cat "$tree/usr/share/bunix/desktop-version")
cat >"$tree/DEBIAN/control" <<C
Package: bunix-desktop
Version: $version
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
# The files in /etc as they are shipped, with their sums. The next version and
# the removal see by them what the user has changed.
mkdir -p "$tree/usr/share/bunix"
(cd "$tree" && find etc -type f | LC_ALL=C sort | while IFS= read -r f; do echo "$(sha256sum <"$f" | cut -c1-64)  /$f"; done) >"$tree/usr/share/bunix/desktop-etc.sums"
# keep_changed: a file of the desktop in /etc that the user can have changed is
# copied to $kept, at every version, and no earlier copy is written over. Unchanged
# is: as the version that is there shipped it, as the new one has it, or as
# another package of Debian shipped it. A layer from before has no sums: then
# each file that differs is copied.
keep_changed() {
	cat <<'K'
kept=/var/lib/bunix/replaced
old=/usr/share/bunix/desktop-etc.sums
{ printf '%s\n' "$new"; cat "$old" 2>/dev/null || :; } | awk 'NF == 2 { print $2 }' | LC_ALL=C sort -u | while IFS= read -r f; do
	[ -f "$f" ] || continue
	s="$(sha256sum <"$f" | cut -c1-64)  $f"
	! printf '%s\n' "$new" | grep -qxF "$s" || continue
	! grep -qsxF "$s" "$old" || continue
	! dpkg-query -W -f '${Conffiles}\n' 2>/dev/null | grep -qF " $f $(md5sum <"$f" | cut -c1-32)" || continue
	d=$kept$f n=1
	while [ -e "$d" ] && ! cmp -s "$f" "$d"; do n=$((n + 1)) d=$kept$f.$n; done
	# On the disk before dpkg takes the file away, or a cut can leave an empty copy.
	[ -e "$d" ] || { mkdir -p "${d%/*}" && cp -p "$f" "$d.new" && sync "$d.new" && mv "$d.new" "$d" && sync -f "$d"; }
done
K
}
# Without a list of conffiles: what is ours goes with the package.
{
	printf '#!/bin/sh\nset -e\nnew=%s\n' "'$(cat "$tree/usr/share/bunix/desktop-etc.sums")'"
	keep_changed
	cat <<C
for f in $aside; do dpkg-divert --package bunix-desktop --divert "\$f.debian" --rename --add "\$f" >/dev/null; done
C
} >"$tree/DEBIAN/preinst"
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
{
	printf '#!/bin/sh\nset -e\n[ "$1" = remove ] || exit 0\nnew=\n'
	keep_changed
	cat <<'C'
systemctl disable --now web-desktop-menu.path >/dev/null 2>&1 || :
rm -f /var/lib/podos/web-menu /var/lib/podos/web-programs
dpkg-query -L bunix-desktop | while IFS= read -r f; do
	case "$f" in /usr/share/icons/bunix-*/index.theme) rm -f "${f%/*}/icon-theme.cache" ;; esac
done
C
} >"$tree/DEBIAN/prerm"
chmod 755 "$tree/DEBIAN/preinst" "$tree/DEBIAN/postinst" "$tree/DEBIAN/prerm" "$tree/DEBIAN/postrm"
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}"
find "$tree" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
dpkg-deb --root-owner-group -Zxz -z9 -b "$tree" "$out" >/dev/null
# What the page says about it (app/systems.ts): the version, and the KiB on the drive.
echo "$version $(sed -n 's/^Installed-Size: //p' "$tree/DEBIAN/control")" >"${out%.deb}.version"
echo "package: $out, $(wc -c <"$out") bytes, $(sha256sum <"$out" | cut -c1-12)"

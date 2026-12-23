#!/bin/bash
# SPDX-License-Identifier: 0BSD
# The customize hook of the desktop layer: files, units and the caches that
# each program with a window looks for at its start. A cache that is not in
# the image is made again in each start: without the one of fontconfig, a
# small editor needs 40% more instructions.
#
#   desktop/image/hook.sh ROOT AGENT
#
# AGENT is web-desktop-agent for the architecture of ROOT. The programs of
# ROOT run in a chroot. Exit codes: 0 done, 1 a step failed, 64 usage.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=${1:-} agent=${2:-}
[ -d "$root" ] && [ -f "$agent" ] || { sed -n '8,8p' "$0" | sed 's/^# *//' >&2; exit 64; }
in_root() { env -i PATH=/usr/sbin:/usr/bin HOME=/root LC_ALL=C.UTF-8 SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}" chroot "$root" "$@"; }

(cd "$here/files" && find . -type f) | while read -r f; do
	case $f in ./usr/lib/podos/*) m=755 ;; *) m=644 ;; esac
	# The files of a program that is not in this image stay out.
	case $f in ./usr/lib/firefox-esr/*) [ -d "$root/usr/lib/firefox-esr" ] || continue ;; esac
	install -D -m "$m" "$here/files/$f" "$root/$f"
done
install -D -m 755 "$agent" "$root/usr/lib/podos/web-desktop-agent"
in_root systemctl enable web-desktop-menu.path >/dev/null 2>&1

lib=$(basename "$(dirname "$(find "$root/usr/lib" -maxdepth 2 -name 'libc.so.6' | head -n 1)")")
in_root fc-cache -s -f
for d in "$root"/usr/share/icons/*/; do
	[ ! -f "$d/index.theme" ] || in_root gtk-update-icon-cache -q -f "${d#"$root"}"
done
in_root "/usr/lib/$lib/glib-2.0/glib-compile-schemas" /usr/share/glib-2.0/schemas
in_root "/usr/lib/$lib/gdk-pixbuf-2.0/gdk-pixbuf-query-loaders" --update-cache
in_root "/usr/lib/$lib/libgtk-3-0t64/gtk-query-immodules-3.0" --update-cache
in_root update-mime-database /usr/share/mime
in_root update-desktop-database -q /usr/share/applications
install -d "$root/var/lib/podos"
in_root icewm-menu-fdo --no-sep-others >"$root/var/lib/podos/web-menu"

# A build that lost a cache would only be slow, and nobody would see why.
for f in "usr/lib/$lib/gdk-pixbuf-2.0/2.10.0/loaders.cache" "usr/lib/$lib/gtk-3.0/3.0.0/immodules.cache" usr/share/glib-2.0/schemas/gschemas.compiled usr/share/mime/mime.cache usr/share/icons/Adwaita/icon-theme.cache var/lib/podos/web-menu; do
	[ -s "$root/$f" ] || { echo "desktop: no $f" >&2; exit 1; }
done
ls "$root"/var/cache/fontconfig/*.cache-* >/dev/null || { echo "desktop: fontconfig made no cache" >&2; exit 1; }

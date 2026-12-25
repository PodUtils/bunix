#!/bin/bash
# SPDX-License-Identifier: 0BSD
# The hook of each feature with windows: the caches that a program looks for
# at its start. A cache that is not in the image is made again in each start:
# without the one of fontconfig, a small editor needs 40% more instructions.
#
#   hook.sh ROOT     (desktop/build.sh features puts it into each feature)
#
# The packages and the files of the feature are in ROOT already. The programs
# of ROOT run in a chroot. Exit codes: 0 done, 1 a step failed, 64 usage.
set -euo pipefail

root=${1:-}
[ -d "$root/usr" ] || { echo "usage: hook.sh ROOT" >&2; exit 64; }
in_root() { env -i PATH=/usr/sbin:/usr/bin HOME=/root LC_ALL=C.UTF-8 SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}" chroot "$root" "$@"; }
# A build that lost a cache would only be slow, and nobody would see why.
must() { [ -s "$root/$1" ] || { echo "hook: no $1" >&2; exit 1; }; }

chmod 755 "$root"/usr/lib/podos/web-desktop*
# It must run on this system: its text for a wrong use is the proof.
said=$(in_root /usr/lib/podos/web-desktop-agent --help 2>&1) || true
case $said in usage:*) ;; *) echo "hook: the agent of the desktop does not run: $said" >&2; exit 1 ;; esac
in_root systemctl enable web-desktop-menu.path >/dev/null 2>&1
lib=$(basename "$(dirname "$(find "$root/usr/lib" -maxdepth 2 -name libc.so.6 | head -n 1)")")

# The cache names each directory of fonts with its time. So the build gives
# them their last time first. With -f, because a package can have made a cache
# of a part.
[ -z "${SOURCE_DATE_EPOCH:-}" ] || find "$root/usr/share/fonts" -newermt "@$SOURCE_DATE_EPOCH" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
in_root env -u SOURCE_DATE_EPOCH fc-cache -s -f
ls "$root"/var/cache/fontconfig/*.cache-* >/dev/null || { echo "hook: fontconfig made no cache" >&2; exit 1; }
for d in "$root"/usr/share/icons/*/; do
	[ ! -f "$d/index.theme" ] || in_root gtk-update-icon-cache -q -f "${d#"$root"}"
done
must usr/share/icons/Adwaita/icon-theme.cache
in_root "/usr/lib/$lib/glib-2.0/glib-compile-schemas" /usr/share/glib-2.0/schemas
must usr/share/glib-2.0/schemas/gschemas.compiled
in_root "/usr/lib/$lib/gdk-pixbuf-2.0/gdk-pixbuf-query-loaders" --update-cache
must "usr/lib/$lib/gdk-pixbuf-2.0/2.10.0/loaders.cache"
in_root "/usr/lib/$lib/libgtk-3-0t64/gtk-query-immodules-3.0" --update-cache
must "usr/lib/$lib/gtk-3.0/3.0.0/immodules.cache"
in_root update-mime-database /usr/share/mime
must usr/share/mime/mime.cache
in_root update-desktop-database -q /usr/share/applications
must usr/share/applications/mimeinfo.cache
in_root /usr/lib/podos/web-desktop menu
# The cache must be good for a program of the user: then this makes nothing new.
[ -z "$(in_root env -u SOURCE_DATE_EPOCH FC_DEBUG=128 fc-match sans 2>&1 | grep -i 'scanning dir /usr/share/fonts')" ] || { echo "hook: the cache of fontconfig is not valid" >&2; exit 1; }
must var/lib/podos/web-menu
if [ -d "$root/usr/share/bunix/look" ]; then
	must var/lib/podos/web-programs
	must usr/lib/systemd/user/web-desktop-shell.service
	grep -q '^Wants=.*web-desktop-shell.service' "$root/usr/lib/systemd/user/web-desktop.target" || { echo "hook: nothing starts the taskbar" >&2; exit 1; }
	said=$(in_root /usr/bin/web-desktop-shell 2>&1) || true
	case $said in usage:*) ;; *) echo "hook: the taskbar of the desktop does not run: $said" >&2; exit 1 ;; esac
fi

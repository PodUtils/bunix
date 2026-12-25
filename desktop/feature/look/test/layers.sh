#!/bin/bash
# SPDX-License-Identifier: 0BSD
# layers.sh LAYERS LOOK OUT : photographs of the finished layers, with their own shell, window manager and programs.
# As root on a machine of their architecture (features.yml, job photos).
#
#   LAYERS  what images/systems/ci.sh debian-features of podos made: the image, the layers and the lists of the selections
#   LOOK    desktop/feature/look of the same commit, and in LOOK/out-2x the look for 192 dpi (../make.sh with DOUBLE=1): only for
#           pictures with twice the pixels. It adds files, and never takes the place of one that a layer has
#   NAMES, THEMES, SCALES   only these (for a trial)
#   TRY_OVER  a tree that lies over the layers, TRY_QEMU  a static emulator: trials without new layers or on another machine.
#             Their photographs say "trial" in made.json, and design/scene/same.py refuses them
#   OUT     gets the photographs, and made.json: the SHA-256 of the image and of each layer
set -euo pipefail
layers=$(realpath "$1") look=$(realpath "$2") out=$(realpath -m "$3") want=desktop+firefox+office
w=$(mktemp -d "${TMPDIR:-/var/tmp}/photos.XXXX") r=$w/root; mkdir -p "$out" "$w/up" "$w/work" "$r"
end() { for m in $(awk -v w="$w/" 'index($2, w) == 1 { print $2 }' /proc/mounts | sort -r); do umount -l "$m" || :; done; rm -rf --one-file-system "$w"; }
trap end EXIT
image=$(find "$layers" -maxdepth 1 -name '*.kwroot.erofs' | head -1); [ -n "$image" ] || { echo "layers: no image in $layers" >&2; exit 1; }
# The list of the selection has its layers from the lowest to the highest.
mapfile -t parts < <(python3 -c 'import json,sys; print(*(l["name"] for l in json.load(open(sys.argv[1]))["layers"]), sep="\n")' "$layers/$want.json")
lower='' n=0
for f in "$image" "${parts[@]/%/.erofs}"; do
	case $f in /*) ;; *) f=$layers/$f ;; esac
	mkdir "$w/l$n"; { mount -t erofs -o ro,loop "$f" "$w/l$n" 2>/dev/null || fsck.erofs --extract="$w/l$n" --overwrite "$f" >/dev/null; }; lower=$w/l$n${lower:+:$lower}; n=$((n + 1))
done
mount -t overlay overlay -o "lowerdir=$lower,upperdir=$w/up,workdir=$w/work" "$r"
[ -z "${TRY_OVER:-}" ] || cp -a "$TRY_OVER/." "$r/"
[ -z "${TRY_QEMU:-}" ] || install -D -m 755 "$TRY_QEMU" "$r/usr/libexec/qemu-binfmt/aarch64-binfmt-P"
mount --bind /dev "$r/dev"; mount -t devpts devpts "$r/dev/pts" -o newinstance,ptmxmode=0666,mode=620; mount -t tmpfs tmpfs "$r/dev/shm"; mount -t proc proc "$r/proc"; mount -t sysfs -o ro sysfs "$r/sys"; mount -t tmpfs tmpfs "$r/tmp"; mount -t tmpfs tmpfs "$r/run"
rm -f "$r/etc/resolv.conf"; cp /etc/resolv.conf "$r/etc/"; printf '#!/bin/sh\nexit 101\n' >"$r/usr/sbin/policy-rc.d"; chmod 755 "$r/usr/sbin/policy-rc.d"
mkdir -p "$r/look/src" "$r/look/native" "$r/look/parts2" "$r/look/pics"; cp -r "$look/." "$r/look/src/"; rm -rf "$r/look/src/out-2x"
inside() { chroot "$r" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C.UTF-8 DEBIAN_FRONTEND=noninteractive LAYERS=1 SHAPES=1 "$@"; }
inside dpkg-query -W -f '${Package} ${Version}\n' | sort >"$w/before"
# Only the tools of the photographer come from outside, and no package of a layer may change for them.
inside apt-get -qq update
inside apt-get -qq install -y --no-install-recommends --no-upgrade xvfb x11-xserver-utils x11-utils xdotool wmctrl imagemagick faketime \
	python3-numpy python3-pil at-spi2-core python3-pyatspi openssl libnss3-tools procps fontconfig libgtk-3-bin >/dev/null
inside dpkg-query -W -f '${Package} ${Version}\n' | sort >"$w/after"
changed=$(comm -23 "$w/before" "$w/after"); [ -z "$changed" ] || { printf 'layers: the tools changed packages of the layers:\n%s\n' "$changed" >&2; exit 1; }
[ ! -d "$look/out-2x/usr/share" ] || cp -rn "$look/out-2x/usr/share/." "$r/usr/share/"
# The list of programs for the bar and the menu, as the desktop makes it at its start.
inside /usr/lib/podos/web-desktop menu || echo "layers: no list of programs made"
scales=1; [ ! -d "$look/out-2x" ] || scales="2 1"; names=${NAMES:-desktop files terminal writer editor firefox}
# A picture that is missing, or a window that did not take its size (Firefox now and then), is not good.
bad() { # THEME SCALE
	local p least
	for p in ${names/desktop/icons dock clock}; do
		case $p in firefox) least=508 ;; files | terminal | writer | editor) least=380 ;; *) least=1 ;; esac
		[ "$(inside identify -format %w "/look/parts2/debian-$1-${2}x-$p.png" 2>/dev/null || echo 0)" -ge $((least * $2)) ] || echo "$p"
	done
}
for m in ${THEMES:-light dark}; do for s in ${SCALES:-$scales}; do again=$names; for _ in 1 2 3 4; do
	inside bash /look/src/test/r1.sh "$m" "$s" $again | tail -14
	again=$(bad "$m" "$s" | sed 's/^\(icons\|dock\|clock\)$/desktop/' | sort -u); [ -z "$again" ] && break; echo "layers: $m ${s}x again:" $again
done; [ -z "$again" ] || { echo "layers: no good picture of" $again >&2; exit 1; }; done; done
# The simple look of setup, one picture for both themes.
case " $names " in *" files "*) inside bash /look/src/test/parts2.sh debian light 1 simple | tail -3; [ -s "$r/look/parts2/debian-simple-1x.png" ] || { echo "layers: no picture of the simple look" >&2; exit 1; } ;; esac
cp "$r"/look/parts2/*.png "$r"/look/parts2/*.json "$r"/look/parts2/*.log "$out/"
{ printf '{\n\t"about": "What these photographs show: the image and the layers by their SHA-256. scripts/check.sh compares them with inputs.lock.json.",\n\t"files": {\n'
	printf '\t\t"%s": "%s"' "$(basename "$image")" "$(sha256sum <"$image" | cut -c1-64)"
	for n in "${parts[@]}"; do printf ',\n\t\t"debian-%s.erofs": "%s"' "${n//+/_}" "$(sha256sum <"$layers/$n.erofs" | cut -c1-64)"; done; printf '\n\t}%s\n}\n' "${TRY_OVER:+,
	\"trial\": true}"; } >"$out/made.json"
cat "$out/made.json"

#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Build the image with the desktop: the image of podos plus the packages of
# layers/ and the files of files/.
#
#   PODOS=DIR desktop/image/build.sh BASE.erofs OUT.erofs [LIST...]
#
#   PODOS  a checkout of podos: images/pin.env (the snapshot of Debian) and
#          web/image/tools/arch-ns.py (programs of another architecture)
#   BASE   the image of podos, web/image/build.sh
#   LIST   package lists. Default: layers/desktop.list layers/apps.list
#
#   AGENT  web-desktop-agent for the image (desktop/build.sh agent).
#          Default: desktop/dist/guest/web-desktop-agent.ARCH
#   ARCH   default: arm64
#   WORK   a directory for the tree. Default: desktop/.work/image
#   CPUS   the CPUs of the container, as docker takes them
#
# Next to OUT come .packages.txt and .sizes.txt. It needs docker and Linux
# 6.7 or later. Exit codes: 0 done, 1 a step failed, 64 usage.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
arch=${ARCH:-arm64}
if [ "${1:-}" != --inside ]; then
	[ $# -ge 2 ] || { sed -n '6,20p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 64; }
	base=$(realpath "$1") out=$(realpath -m "$2")
	shift 2
	[ $# -gt 0 ] || set -- "$here/layers/desktop.list" "$here/layers/apps.list"
	podos=$(realpath "${PODOS:?set PODOS}") work=${WORK:-$here/../.work/image} agent=$(realpath "${AGENT:-$here/../dist/guest/web-desktop-agent.$arch}")
	mkdir -p "$work" "$(dirname "$out")"
	work=$(realpath "$work")
	cat "$@" | grep -v -e '^#' -e '^$' >"$work/packages"
	cp "$agent" "$work/agent"
	tag=bunix-desktop-image:$(sha256sum <"$here/Dockerfile" | cut -c1-12)
	docker image inspect "$tag" >/dev/null 2>&1 || docker build -q -t "$tag" - <"$here/Dockerfile" >&2
	docker run --rm --privileged --network host ${CPUS:+--cpuset-cpus "$CPUS"} -e "OWNER=$(id -u):$(id -g)" -e "ARCH=$arch" \
		-v "$here:/desktop:ro" -v "$podos:/podos:ro" -v "$work:/work" -v "$base:/base.erofs:ro" "$tag" \
		python3 -I /podos/web/image/tools/arch-ns.py "$arch" bash /desktop/build.sh --inside
	mv "$work/out.erofs" "$out"
	mv "$work/out.packages.txt" "${out%.erofs}.packages.txt"
	exit
fi

# --- in the container, as root of a namespace for programs of the image ------
. /podos/images/pin.env
export SOURCE_DATE_EPOCH
t=/work/tree
rm -rf "$t"
mkdir -p "$t"
fsck.erofs --extract="$t" --overwrite --preserve /base.erofs >/dev/null
b=$t/tmp/build
mkdir -p "$b/lists/partial" "$b/archives/partial"
for s in debian:$DEBIAN_SUITE debian:$DEBIAN_SUITE-updates debian-security:$DEBIAN_SUITE-security; do
	echo "deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] http://snapshot.debian.org/archive/${s%:*}/$DEBIAN_SNAPSHOT ${s#*:} main"
done >"$b/sources.list"
mv "$t/etc/resolv.conf" "$b/resolv.conf"
cp /etc/resolv.conf "$t/etc/resolv.conf"
printf '#!/bin/sh\nexit 101\n' >"$t/usr/sbin/policy-rc.d"
chmod 755 "$t/usr/sbin/policy-rc.d"
mount -t proc proc "$t/proc"
mount -t tmpfs tmpfs "$t/run"
mount --rbind /dev "$t/dev"
in_root() { env -i PATH=/usr/sbin:/usr/bin HOME=/root LC_ALL=C.UTF-8 DEBIAN_FRONTEND=noninteractive SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" chroot "$t" "$@"; }
apt() {
	in_root apt-get -o Dir::Etc::sourcelist=/tmp/build/sources.list -o Dir::Etc::sourceparts=/nonexistent -o Dir::State::lists=/tmp/build/lists \
		-o Dir::Cache::archives=/tmp/build/archives -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= -o Acquire::Retries=8 \
		-o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-unsafe-io -o APT::Sandbox::User=root "$@"
}
run() { "$@" >>/work/build.log 2>&1 || { tail -n 25 /work/build.log >&2; echo "desktop: $1 $2 failed" >&2; exit 1; }; }
: >/work/build.log
run apt update
mapfile -t packages </work/packages
run apt install -y --no-install-recommends "${packages[@]}"
rm "$t/usr/sbin/policy-rc.d" "$t/etc/resolv.conf"
mv "$b/resolv.conf" "$t/etc/resolv.conf"
run /desktop/hook.sh "$t" /work/agent
umount -l "$t/dev" "$t/run" "$t/proc"
rm -rf "$b" "$t"/var/log/apt/* "$t/var/log/dpkg.log" "$t/var/log/alternatives.log" "$t/var/cache/ldconfig/aux-cache"
# No time later than the snapshot. The times of directories stay, because the cache of fontconfig has them.
find "$t" -newermt "@$SOURCE_DATE_EPOCH" ! -path "$t/usr/share/fonts*" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
awk '/^Package:/ { p = $2 } /^Version:/ { print p " " $2 }' "$t/var/lib/dpkg/status" | LC_ALL=C sort >/work/out.packages.txt
rm -f /work/out.erofs
mkfs.erofs --quiet --workers="$(nproc)" -zzstd,level="${LEVEL:-9}" -C65536 -L kwroot -T "$SOURCE_DATE_EPOCH" --mkfs-time --preserve-mtime /work/out.erofs "$t"
chown "$OWNER" /work /work/out.* /work/build.log
ls -l /work/out.erofs

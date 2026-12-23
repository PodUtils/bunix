#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Build one image with features in it, for the tests: the image of podos plus
# the packages, the files and the hook of each feature. The product has each
# feature as a layer of its own.
#
#   PODOS=DIR FEATURES=DIR desktop/feature/merged.sh BASE.erofs OUT.erofs NAME...
#
#   PODOS     a checkout of podos: images/pin.env (the snapshot of Debian) and
#             images/tools/arch-ns.py (programs of another architecture)
#   FEATURES  the output of desktop/build.sh features
#   BASE      the image of podos, web/image/build.sh
#   ARCH      default: arm64
#   WORK      a directory for the tree. Default: desktop/.work/image
#   CPUS      the CPUs of the container, as docker takes them
#
# Next to OUT come .packages.txt, and .json if BASE has one. It needs docker and Linux 6.7 or later.
# Exit codes: 0 done, 1 a step failed, 64 usage.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
arch=${ARCH:-arm64}
if [ "${1:-}" != --inside ]; then
	[ $# -ge 3 ] || { sed -n '6,17p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 64; }
	base=$(realpath "$1") out=$(realpath -m "$2")
	shift 2
	podos=$(realpath "${PODOS:?set PODOS}") features=$(realpath "${FEATURES:?set FEATURES}") work=${WORK:-$here/../.work/image}
	mkdir -p "$work" "$(dirname "$out")"
	work=$(realpath "$work")
	tag=bunix-desktop-image:$(sha256sum <"$here/Dockerfile" | cut -c1-12)
	docker image inspect "$tag" >/dev/null 2>&1 || docker build -q -t "$tag" - <"$here/Dockerfile" >&2
	docker run --rm --privileged --network host ${CPUS:+--cpuset-cpus "$CPUS"} -e "OWNER=$(id -u):$(id -g)" -e "ARCH=$arch" \
		-v "$here:/desktop:ro" -v "$features:/features:ro" -v "$podos:/podos:ro" -v "$work:/work" -v "$base:/base.erofs:ro" "$tag" \
		python3 -I /podos/images/tools/arch-ns.py "$arch" bash /desktop/merged.sh --inside "$@"
	mv "$work/out.erofs" "$out"
	mv "$work/out.packages.txt" "${out%.erofs}.packages.txt"
	# The description beside the image (podos-machine-1), which app/ reads: that of the base, with this root.
	[ ! -f "${base%.erofs}.json" ] || python3 -I - "${base%.erofs}.json" "$out" "$@" >"${out%.erofs}.json" <<'PY'
import hashlib, json, os, sys
about, out, *features = sys.argv[1:]
d = json.load(open(about))
with open(out, "rb") as f:
    sha = hashlib.file_digest(f, "sha256").hexdigest()
d["root"].update(asset=os.path.basename(out), size=os.path.getsize(out), sha256=sha, id=f'{d["root"]["id"]}+{"+".join(features)}')
json.dump(d, sys.stdout, indent=1)
PY
	exit
fi

# --- in the container, as root of a namespace for programs of the image ------
shift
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
for f; do
	mapfile -t packages < <(grep -v -e '^#' -e '^$' "/features/$f/packages.debian")
	run apt install -y --no-install-recommends "${packages[@]}"
	[ ! -d "/features/$f/files" ] || cp -a --no-preserve=ownership "/features/$f/files/." "$t/"
	run /features/"$f"/hook.sh "$t"
	echo "$f: $(du -sm "$t" --exclude="$t/proc" --exclude="$t/dev" --exclude="$t/run" --exclude="$t/tmp" | cut -f1) MB in all" >>/work/build.log
done
rm "$t/usr/sbin/policy-rc.d" "$t/etc/resolv.conf"
mv "$b/resolv.conf" "$t/etc/resolv.conf"
umount -l "$t/dev" "$t/run" "$t/proc"
rm -rf "$b" "$t"/var/log/apt/* "$t/var/log/dpkg.log" "$t/var/log/alternatives.log" "$t/var/cache/ldconfig/aux-cache"
# No time later than the snapshot.
find "$t" -newermt "@$SOURCE_DATE_EPOCH" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
awk '/^Package:/ { p = $2 } /^Version:/ { print p " " $2 }' "$t/var/lib/dpkg/status" | LC_ALL=C sort >/work/out.packages.txt
rm -f /work/out.erofs
mkfs.erofs --quiet --workers="$(nproc)" -zzstd,level="${LEVEL:-9}" -C65536 -L kwroot -T "$SOURCE_DATE_EPOCH" --mkfs-time --preserve-mtime /work/out.erofs "$t"
chown "$OWNER" /work /work/out.* /work/build.log
ls -l /work/out.erofs

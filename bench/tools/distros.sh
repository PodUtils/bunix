# SPDX-License-Identifier: 0BSD
# shellcheck shell=bash
# The systems that setup.sh can make. setup.sh reads this file.
#
#   alpine     the Alpine image, with python3
#   alpinecc   the same, with a C compiler, zlib and OpenSSL, for the check "cc"
#   debian     the Debian image, with python3
#   debianwork the same, with the programs and files of the set "work"

: "${here:?}" "${W:?}"

packages() {
	case $1 in
	alpine) echo python3 python3-pyc ;;
	alpinecc) echo python3 python3-pyc build-base zlib-dev openssl-dev ;;
	debian) echo python3 ;;
	debianwork) echo python3 git make gcc libc6-dev vim zstd xz-utils procps ;;
	debianwork-repo) echo jq ripgrep tmux sqlite3 ;;
	esac
}

# The published image of the guest.
guest_image() {
	local from=$1
	case $1 in alpinecc) from=alpine ;; debianwork) from=debian ;; esac
	fetch "$from.erofs" "https://github.com/pithings/unkernel/releases/download/v$UNKERNEL/$from.erofs"
	cp -u "dl/$from.erofs" "images/$1.erofs"
}

mini() { echo "alpine-minirootfs-$ALPINE.4-$1.tar.gz"; }

# The packages for both CPUs, from the signed index of Alpine. The guest and
# the native root verify the signature when they install them.
packages_apk() {
	local base=https://dl-cdn.alpinelinux.org/alpine/v$ALPINE/main arch v tmp
	if [ ! -x apk.static ]; then
		v=$(curl -fsSL "$base/x86_64/APKINDEX.tar.gz" | tar -xzO APKINDEX 2>/dev/null |
			awk '/^P:/ { p = $0 } /^V:/ && p == "P:apk-tools-static" { print substr($0, 3) }')
		curl -fsSL "$base/x86_64/apk-tools-static-$v.apk" | tar -xzO sbin/apk.static >apk.static 2>/dev/null
		chmod +x apk.static
	fi
	for arch in x86_64 aarch64; do
		[ -f "pool/$1/$arch/APKINDEX.tar.gz" ] && continue
		say "fetch the packages of $1 for $arch"
		mkdir -p "pool/$1/$arch"
		tmp=$(mktemp -d "$W/tmp.XXXXXX")
		# The keys are those of the pinned root file system.
		tar -xzf "dl/$(mini x86_64)" -C "$tmp" ./usr/share/apk/keys
		mkdir -p "$tmp/etc/apk"
		cp -rL "$tmp/usr/share/apk/keys/$arch" "$tmp/etc/apk/keys"
		local apk=(./apk.static --arch "$arch" --root "$tmp"
			--repositories-file /dev/null -X "$base" --no-cache)
		"${apk[@]}" add -q --initdb --usermode
		# shellcheck disable=SC2046
		"${apk[@]}" fetch -q --recursive -o "pool/$1/$arch" $(packages "$1")
		curl -fsSL -o "pool/$1/$arch/APKINDEX.tar.gz" "$base/$arch/APKINDEX.tar.gz"
		rm -rf "$tmp"
	done
}

# One ext4 image with the programs, the inputs and the packages. The guest
# mounts it read-only at /mnt/bench. The native roots use the same directory.
tools_disk() {
	local out=images/tools-$1.ext4 stage=stage/$1 sum
	rm -rf "$stage"
	mkdir -p "$stage"
	cp -r bin inputs "$stage/"
	cp -r "pool/$1" "$stage/pool"
	cp "$here/prepare.sh" "$stage/"
	packages "$1" >"$stage/packages"
	[ "$1" != alpinecc ] || cp -r src/build17 "$stage/build17"
	[ "$1" != debianwork ] || cp -r work "$stage/work"
	sum=$(cd "$stage" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)
	if [ ! -f "$out" ] || [ "$(cat "$out.src" 2>/dev/null)" != "$sum" ]; then
		say "make $out"
		rm -f "$out"
		# The guest is arm64: the large files for x86-64 stay on the host.
		if [ "$1" = debianwork ]; then
			rm -rf "$stage.guest"
			cp -rl "$stage" "$stage.guest"
			stage=$stage.guest
			rm -rf "$stage/pool/x86_64" "$stage/work/x86_64"
		fi
		mke2fs -q -t ext4 -O ^has_journal -m 0 -L benchtools -d "$stage" "$out" $(($(du -sm "$stage" | cut -f1) + 64))M
		echo "$sum" >"$out.src"
		sha256sum "$out" | cut -d' ' -f1 >"$out.sha256"
	fi
}

# The root of a target on the host: the same distribution, for the host CPU or
# for arm64 (qemu-user). The harness copies it for each run.
host_root() { # DISTRO ARCH QEMU
	local r=rootfs/$1-$2 key
	key=$(cat "images/tools-$1.ext4.src")
	[ "$(cat "$r.done" 2>/dev/null)" != "$key" ] || return 0
	say "make the root $r"
	sudo rm -rf "$W/$r"
	mkdir -p rootfs
	sudo mkdir "$W/$r"
	case $1 in
	alpine*) sudo tar -xzf "dl/$(mini "$2")" -C "$W/$r" ;;
	debian*) sudo tar -xf "dl/debian-$2.tar" -C "$W/$r" ;;
	esac
	sudo sh "$here/enter.sh" "$W/$r" "$3" "$W/stage/$1" sh /mnt/bench/prepare.sh
	echo "$key" >"$r.done"
}

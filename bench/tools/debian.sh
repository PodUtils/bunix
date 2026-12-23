# SPDX-License-Identifier: 0BSD
# shellcheck shell=bash
# The Debian part of setup.sh. One date of snapshot.debian.org pins all
# packages; apt and debootstrap verify them with the keys of Debian.
: "${W:?}"
SNAPSHOT=https://snapshot.debian.org/archive/debian/20261215T000000Z
DEBIAN=trixie
KEYRING=debian-archive-keyring_2025.1_all.deb

# debootstrap from the snapshot itself: it is one shell script and its data.
get_debootstrap() {
	[ -x debootstrap/usr/sbin/debootstrap ] && return
	local file
	file=$(curl -fsSL "$SNAPSHOT/dists/$DEBIAN/main/binary-all/Packages.xz" | xz -d |
		awk '/^Package: / { p = $2 } /^Filename: / && p == "debootstrap" { print $2 }')
	[ -n "$file" ] || file=$(curl -fsSL "$SNAPSHOT/dists/$DEBIAN/main/binary-amd64/Packages.xz" | xz -d |
		awk '/^Package: / { p = $2 } /^Filename: / && p == "debootstrap" { print $2 }')
	curl -fsSL -o dl/debootstrap.deb "$SNAPSHOT/$file"
	mkdir -p debootstrap
	dpkg-deb -x dl/debootstrap.deb debootstrap
}

packages_deb() { # DISTRO
	local arch deb
	get_debootstrap
	for arch in x86_64 aarch64; do
		deb=$([ $arch = x86_64 ] && echo amd64 || echo arm64)
		[ "$(cat "pool/$1/$arch/.done" 2>/dev/null)" != "$(packages "$1")" ] || continue
		say "fetch the packages of $1 for $arch"
		rm -rf "pool/$1/$arch"
		mkdir -p "pool/$1/$arch"
		# The host resolves nothing: a private apt with its own directories
		# lists all that python3 needs, from an empty system.
		local a=$W/apt-$arch
		rm -rf "$a"
		mkdir -p "$a"/{lists/partial,cache/archives/partial,etc}
		: >"$a/status"
		echo "deb [signed-by=$W/debian-keys.gpg check-valid-until=no] $SNAPSHOT $DEBIAN main" >"$a/etc/sources.list"
		[ -f debian-keys.gpg ] || debian_keys
		local apt=(apt-get -q -o "Dir::State=$a" -o "Dir::State::status=$a/status" -o "Dir::Cache=$a/cache" -o "Dir::Etc=$a/etc"
			-o "Dir::Etc::sourceparts=/dev/null" -o "Dir::Etc::trustedparts=/dev/null" -o "Dir::Etc::parts=/dev/null" -o "Dir::Etc::preferencesparts=/dev/null"
			-o "APT::Architecture=$deb" -o "APT::Architectures=$deb" -o "Debug::NoLocking=1" -o "APT::Install-Recommends=0")
		"${apt[@]}" update >/dev/null
		# shellcheck disable=SC2046
		"${apt[@]}" --download-only -y install $(packages "$1") >/dev/null
		cp "$a"/cache/archives/*.deb "pool/$1/$arch/"
		packages "$1" >"pool/$1/$arch/.done"
	done
	if [ ! -f dl/debian-x86_64.tar ]; then
		say "make the Debian root for x86_64"
		sudo rm -rf "$W/debian-root"
		# The user owns the output files, not root.
		# shellcheck disable=SC2024
		sudo env DEBOOTSTRAP_DIR="$W/debootstrap/usr/share/debootstrap" "$W/debootstrap/usr/sbin/debootstrap" \
			--variant=minbase --arch=amd64 --keyring="$W/debian-keys.gpg" "$DEBIAN" "$W/debian-root" "$SNAPSHOT" >debootstrap.log
		# shellcheck disable=SC2024
		sudo tar --one-file-system -C "$W/debian-root" -cf - . >dl/debian-x86_64.tar.part
		mv dl/debian-x86_64.tar.part dl/debian-x86_64.tar
		sudo rm -rf --one-file-system "$W/debian-root"
	fi
}

# The archive keys: from the package debian-archive-keyring of the snapshot.
# Its hash is a pin, because nothing verifies the first key.
debian_keys() {
	fetch debian-archive-keyring.deb "$SNAPSHOT/pool/main/d/debian-archive-keyring/$KEYRING"
	mkdir -p keyring
	dpkg-deb -x dl/debian-archive-keyring.deb keyring
	cat keyring/usr/share/keyrings/debian-archive-keyring.gpg >debian-keys.gpg
}

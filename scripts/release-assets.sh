#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Put the files of a release together (release.yml).
#
#   scripts/release-assets.sh archive SITE.tar TAG OUT   the archive for people
#   scripts/release-assets.sh sources OUT                the source of the GPL parts
#   scripts/release-assets.sh notes TAG OUT              the build record and the notes
#
# `archive` makes OUT/TAG.zip: the site, the two small servers, and the
# licences. `sources` fetches Linux and unkernel at the commits of
# inputs.lock.json, and takes the source archive of podos from the release
# with the inputs. Exit codes: 0 done, 1 a step failed, 64 usage.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
lock() { node -p "JSON.parse(require('fs').readFileSync('inputs.lock.json', 'utf8'))$1"; }

archive() {
	site=$1 name=$2 out=$3
	mkdir -p "$out"
	tmp=$(mktemp -d)
	mkdir -p "$tmp/$name/site"
	tar -xf "$site" -C "$tmp/$name/site"
	cp scripts/serve/serve.py scripts/serve/serve.ps1 scripts/serve/README.txt LICENSE THIRD_PARTY.md "$tmp/$name/"
	node scripts/inputs.mjs get SOURCES.md web-arm64.packages.txt
	cp .work/inputs/SOURCES.md .work/inputs/web-arm64.packages.txt "$tmp/$name/"
	# The same files give the same archive.
	find "$tmp/$name" -exec touch -h -d "@$(git log -1 --format=%ct)" {} +
	(cd "$tmp" && find "$name" -type f | LC_ALL=C sort | TZ=UTC zip -q -X -@ out.zip)
	mv "$tmp/out.zip" "$out/$name.zip"
	cp .work/inputs/web-arm64.packages.txt "$out/"
	rm -rf "$tmp"
}

# source_of NAME OUT: one commit as an archive
source_of() {
	url=$(lock ".git.$1.url") commit=$(lock ".git.$1.commit")
	tmp=$(mktemp -d)
	git init -q "$tmp"
	git -C "$tmp" fetch -q --depth 1 "$url" "$commit"
	# Two steps: a pipe would hide a fault of git behind the good end of xz.
	tar=$2/source-$1-$(echo "$commit" | cut -c1-12).tar
	git -C "$tmp" archive --format=tar --prefix="$1-$commit/" -o "$tar" FETCH_HEAD
	files=$(tar -tf "$tar" | grep -c -v '/$')
	[ "$files" = "$(git -C "$tmp" ls-tree -r FETCH_HEAD | grep -c -v '^160000')" ] || { echo "release-assets: the archive of $1 is not complete" >&2; exit 1; }
	xz -T0 -6 "$tar"
	rm -rf "$tmp"
}

sources() {
	mkdir -p "$1"
	# git writes the archive from another directory.
	set -- "$(cd "$1" && pwd)"
	source_of unkernel "$1"
	source_of linux "$1"
	names=$(node -p "Object.keys(JSON.parse(require('fs').readFileSync('inputs.lock.json', 'utf8')).release.files).filter((n) => n.startsWith('source-') || n.startsWith('config-') || n === 'SOURCES.md').join(' ')")
	[ -n "$names" ] || { echo "release-assets: inputs.lock.json names no source" >&2; exit 1; }
	for n in $names; do
		node scripts/inputs.mjs get "$n"
		cp ".work/inputs/$n" "$1/"
	done
}

notes() {
	cp inputs.lock.json "$2/"
	{
		echo "**A test version.** An update can make a machine that you start with it unusable. Do not keep anything in it that you need."
		echo
		echo "Unpack $1.zip, start serve.ps1 (Windows) or serve.py (Linux, macOS), and open http://localhost:8080/ in Chrome or Edge. README.txt in the archive has the steps."
		echo
		echo "## Build record"
		echo
		echo "* Commit: $(git rev-parse HEAD)"
		for n in unkernel linux podos podcrates; do echo "* $n: $(lock ".git.$n.url") $(lock ".git.$n.commit || JSON.parse(require('fs').readFileSync('inputs.lock.json', 'utf8')).git.$n.note")"; done
		echo "* inputs.lock.json has the SHA-256 of each input file."
		echo "* The site was tested in Chromium on Linux, and this archive in Chrome and Edge on Windows, before the publication."
		echo
		echo "## Source"
		echo
		echo "source-*.tar.* are the complete source of the kernel and the emulator, with the configuration (config-*). SOURCES.md says how to build them. web-arm64.packages.txt lists each Debian package with its version; snapshot.debian.org has the sources."
		echo
		echo "## Verify"
		echo
		echo "    sh scripts/verify-release.sh $1"
		echo
		echo "The signer of SHA256SUMS is .github/workflows/release.yml at refs/heads/main, in a run of the commit above."
	} >"$2/RELEASE-NOTES.md"
}

what=${1:-}
[ "$#" = 0 ] || shift
case "$what:$#" in
archive:3 | sources:1 | notes:2) "$what" "$@" ;;
*) sed -n '3,14s/^# \{0,1\}//p' "$0" >&2; exit 64 ;;
esac

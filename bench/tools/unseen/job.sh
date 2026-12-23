# SPDX-License-Identifier: 0BSD
# shellcheck shell=sh
# A job of the set "unseen": no pack is made from it. $1: a directory with
# files, $2: the new repository. The commits have a fixed date and author, so
# the hash of the last one is known.
set -e
export GIT_AUTHOR_NAME=bench GIT_AUTHOR_EMAIL=bench@example.invalid GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_COMMITTER_NAME=bench GIT_COMMITTER_EMAIL=bench@example.invalid
umask 022
rm -rf "$2"
git init -q -b main "$2"
cd "$2"
n=0
for f in "$1"/*.[ch] "$1"/*.xsl "$1"/README*; do
	n=$((n + 1))
	export GIT_AUTHOR_DATE="$((1700000000 + n)) +0000" GIT_COMMITTER_DATE="$((1700000000 + n)) +0000"
	cat "$f" >"${f##*/}"
	git add "${f##*/}"
	git commit -q -m "add ${f##*/}"
	[ $((n % 2)) = 0 ] || continue
	sed "s/int /long /" "${f##*/}" >new
	mv new "${f##*/}"
	git commit -q --allow-empty -a -m "change ${f##*/}"
done
git tag v1
git mv bzlib.c library.c
git commit -q -m rename
git blame -s library.c | wc -l
git diff --stat v1~5 | tail -n 1
git gc -q
git fsck --strict >/dev/null
git rev-parse HEAD

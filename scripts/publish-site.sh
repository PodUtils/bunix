#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Bring a tested site to https://bunix.ajam.dev, from a PC that wrangler and
# gh know.
#
#   scripts/publish-site.sh [RUN]       RUN: a green run of site.yml on main.
#                                       Default: the newest one
#   scripts/publish-site.sh --back RUN  go back to an earlier public version, at
#                                       any time, with no comparison: the host
#                                       gives its Worker and its files again in
#                                       some seconds (deploy/back.mjs), and then
#                                       steps 4 and 5 bring it from the store,
#                                       with the content of the newer releases
#
# 1. The workflow compare.yml: later visits must go on from the saved memory
#    and be as quick as on the site that is up, and 20 new machines must run
#    with no failed unit and be 20 different machines. For information: the
#    first visit on a slow line.
#    The scoreboard measures both sites in turns, on Linux and in Edge on
#    Windows: a number that is more than 10% worse stops the publication.
# 2. The artifact of the run: only a site that the run built and tested, and
#    each binary in it from a run on GitHub's own machines (scripts/origin.mjs).
# 3. The workflow keep.yml: the content goes into the release `content`, where
#    it stays for the machines that are made with it.
# 4. deploy/deploy.mjs: each file against the hashes of the release, the scan
#    for private names, the label "test version", the limits of the host, and
#    the content of all earlier releases. The new content goes up alone, and
#    each part of it must arrive at several places, from both sources. Only
#    then the page of the new version goes up.
# 5. The workflow live.yml: the public site in Chrome and Edge on Windows. Then
#    site-RUN.json goes into the store: the commit, the Worker, and the version
#    of the host. The way back reads it.
#
# On a day when GitHub has no free machine, steps 1 to 4 do without it:
#   BUNIX_OWN=gate.json    the record of tools/own-gate, for the very same bytes
#   BUNIX_EDGE="RUN..."    the runs of edge.yml, one of them with the scoreboard
#   BUNIX_SITE=DIR         what tools/own-build made (site.tar, build.json), when
#                          GitHub did not even build it. RUN is then a number of
#                          your own for the store, for example the date and time
# Without BUNIX_SITE, RUN is the run whose job "site" built it. The store, and the look from
# GitHub's places, wait 5 minutes for a machine; then this PC fills the store,
# and the hosts of BUNIX_CHECK_VIA are the other places.
# BUNIX_TEST=https://bunix-test….workers.dev/ practises the way back at a test
# address: --back only, and the records are in .work/test and not in the store.
# Exit codes: 0 the public site passed, 1 a step failed, 64 usage.
set -eu

cd "$(dirname "$0")/.."
repo=PodUtils/bunix
back=0
[ "${1:-}" != --back ] || { back=1; shift; }
case "$back$#" in 00 | 01 | 11) ;; *) sed -n '3,45s/^# \{0,1\}//p' "$0" >&2; exit 64 ;; esac
run=${1:-$(gh run list -R $repo -w site.yml -b main -s success -L 1 --json databaseId --jq '.[0].databaseId')}
[ -n "$run" ] || { echo "publish-site: site.yml has no green run on main" >&2; exit 1; }
own=${BUNIX_OWN:-} test=${BUNIX_TEST:-}
[ -z "$test" ] || [ "$back" = 1 ] || { echo "publish-site: BUNIX_TEST is for --back only" >&2; exit 64; }
site=${test:-https://bunix.ajam.dev/} worker=
[ -z "$own" ] || [ -n "${BUNIX_EDGE:-}" ] || { echo "publish-site: BUNIX_OWN needs BUNIX_EDGE: the scoreboard in Edge" >&2; exit 64; }
built=${BUNIX_SITE:-}
if [ -n "$built" ]; then
	[ -n "$own" ] && [ -s "$built/site.tar" ] || { echo "publish-site: BUNIX_SITE needs site.tar in it, and BUNIX_OWN" >&2; exit 64; }
	git fetch -q origin main
	commit=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).commit' "$built/build.json")
	git merge-base --is-ancestor "$commit" origin/main || { echo "publish-site: the commit of this site is not in main" >&2; exit 1; }
elif [ "$back" = 1 ] && record=$(if [ -s ".work/test/site-$run.json" ] && [ -n "$test" ]; then cat ".work/test/site-$run.json"; else curl -qfsSL "https://github.com/$repo/releases/download/content/site-$run.json"; fi); then
	# It was public, so all checks were good then. A site of our own machine has no run at GitHub.
	commit=$(printf %s "$record" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).commit')
	worker=$(printf %s "$record" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).worker.commit')
else record='' commit=$(sh scripts/check-run.sh ${own:+--built} "$run"); fi
# The Worker and its settings come from this checkout: it must be main, with no change.
git fetch -q origin main
[ -z "$(git status --porcelain)" ] && [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "publish-site: this checkout is not a clean main" >&2; exit 1; }
mkdir -p .work
mkdir .work/publish.lock 2>/dev/null || { echo "publish-site: another one runs here, or was stopped hard (then remove .work/publish.lock)" >&2; exit 1; }
dir=
trap 'rm -rf "$dir"; rmdir .work/publish.lock' EXIT
dir=$(mktemp -d)
echo "publish-site: run $run, commit $commit"

. scripts/gh-runs.sh

# start WORKFLOW [ARGS]: dispatch it on main, with a mark in its title, and print the number of the run.
start() { run_start "$@" --ref main -f "mark=$(date +%s)"; }

# machine WORKFLOW [ARGS]: start it, and wait until a machine does it. With our
# own record (BUNIX_OWN) that is 5 minutes at most: then the run is cancelled,
# and the answer is no.
machine() {
	started=$(start "$@") || return 1
	[ -n "$own" ] || { echo "$started"; return 0; }
	for _ in 1 2 3 4 5; do
		sleep 60
		case "$(run_state "$started")" in "" | queued) ;; *) echo "$started"; return 0 ;; esac
	done
	gh run cancel "$started" -R $repo >/dev/null 2>&1 || :
	return 1
}

# The number and the hash of the artifact of the run: a new attempt of the run
# makes another one, and that one did not pass the comparison.
artifact() { [ -z "$built" ] || { sha256sum <"$built/site.tar"; return; }; gh api "repos/$repo/actions/runs/$run/artifacts?name=site" --jq '.artifacts[] | select(.expired | not) | [.id, .digest] | join(" ")'; }

if [ "$back" = 0 ]; then
	tested=$(artifact)
	[ -n "$tested" ] || { echo "publish-site: run $run has no site any more. If it was public: publish-site.sh --back $run" >&2; exit 1; }
	if [ -n "$own" ]; then
		if [ -n "$built" ]; then cp "$built/site.tar" "$dir/"; else gh run download "$run" -R $repo -n site -D "$dir"; fi
		mkdir "$dir/site" "$dir/edge" && tar -xf - -C "$dir/site" <"$dir/site.tar"
		for e in $BUNIX_EDGE; do
			echo "publish-site: Edge https://github.com/$repo/actions/runs/$e"
			run_wait "$e" || { echo "publish-site: the run in Edge is not good. Nothing is published" >&2; exit 1; }
			gh run download "$e" -R $repo -p 'edge-*' -D "$dir/edge/$e"
		done
		node scripts/own-record.mjs "$own" "$dir/site" "$dir/edge" "$commit" || { echo "publish-site: the record is not good for this site. Nothing is published" >&2; exit 1; }
	else
		# BUNIX_COMPARED: a comparison of this run that passed already, against the site that is still up.
		id=${BUNIX_COMPARED:-}
		if [ -n "$id" ]; then
			got=$(gh api "repos/$repo/actions/runs/$id" --jq '[.path, .head_branch, .conclusion, (.display_title | startswith("compare: the site of run '"$run"' "))] | join(" ")')
			[ "$got" = ".github/workflows/compare.yml main success true" ] || { echo "publish-site: run $id is no good comparison of run $run: $got" >&2; exit 1; }
		else id=$(start compare.yml -f "run=$run"); fi
		echo "publish-site: comparison https://github.com/$repo/actions/runs/$id"
		run_wait "$id" && good=1 || good=0
		gh run view "$id" -R $repo --log | grep -o -E '([a-z]*-site|score): .*' | grep -E 'next visit|first visit at|new machines|NOT GOOD|^score:' || true
		[ "$good" = 1 ] || { echo "publish-site: the new site is not as good as the one that is up. Nothing is published" >&2; exit 1; }
	fi

	if [ -z "$built" ] && id=$(machine keep.yml -f "run=$run" ${own:+-f own=true}); then
		echo "publish-site: the store https://github.com/$repo/actions/runs/$id"
		run_wait "$id" || { echo "publish-site: the content is not in the store. Nothing is published" >&2; exit 1; }
	else
		echo "publish-site: this PC fills the store"
		sh scripts/keep-site.sh "$dir/site" "$run" "$commit" || { echo "publish-site: the content is not in the store. Nothing is published" >&2; exit 1; }
	fi

	[ -s "$dir/site.tar" ] || gh run download "$run" -R $repo -n site -D "$dir"
	[ "$(artifact)" = "$tested" ] || { echo "publish-site: the site of run $run is not the one that was compared. Nothing is published" >&2; exit 1; }
	set -- "$dir/site.tar" --run "$run" --commit "$commit"
	release=$(tar -xOf - ./site.json <"$dir/site.tar" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).release')
	# Each binary comes from a machine of GitHub, and the release says from which run.
	tar -xOf - "./c/$release/release.json" <"$dir/site.tar" >"$dir/release.json"
	if [ -n "$built" ]; then node scripts/origin.mjs check "$dir/release.json" --built "$built/build.json"
	else node scripts/origin.mjs check "$dir/release.json" --site-run "$run"; fi || { echo "publish-site: a binary has no proven origin. Nothing is published" >&2; exit 1; }
else
	# The Worker of that time, because the page of that time was tested with it.
	set -- --run "$run" --commit "$commit" --worker "${worker:-$commit}"
	release=$(curl -qfsSL "https://github.com/$repo/releases/download/content/site-$run.tar" | tar -xOf - ./site.json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).release')
fi
npm ci --prefix deploy --ignore-scripts --no-audit --no-fund >/dev/null

# places ARGS: check-live.mjs from this PC, and from each host of
# BUNIX_CHECK_VIA (one command on a line that runs node on its input, for
# example: ssh HOST node -).
places() {
	node scripts/check-live.mjs "$site" "$@" || return 1
	[ -z "${BUNIX_CHECK_VIA:-}" ] || printf '%s\n' "$BUNIX_CHECK_VIA" | while IFS= read -r via; do
		$via "$site" "$@" <scripts/check-live.mjs || exit 1
	done
}

# BUNIX_GO names a file: all checks run, and nothing goes up before that file
# is there. "no" in it ends the script. For a set whose last test still runs.
if [ -n "${BUNIX_GO:-}" ]; then
	echo "publish-site: all checks before the deployment are good. It waits for $BUNIX_GO"
	until [ -s "$BUNIX_GO" ]; do sleep 10; done
	case "$(cat "$BUNIX_GO")" in no*) echo "publish-site: the answer is no. Nothing is published" >&2; exit 1 ;; esac
fi

if [ "$back" = 1 ]; then
	[ -z "$test" ] || set -- "$@" --test "$test"
	printf '%s\n' "${record:-{\}}" >"$dir/record.json"
	node deploy/back.mjs "$dir/record.json" --since "$dir/since.json" ${test:+--test "$test"} || echo "publish-site: the host cannot give that version again. It comes from the store, and that takes some minutes"
	set -- "$@" --since "$dir/since.json"
fi

# First the content alone. Nothing names it, so a part that a place of the
# host does not give harms no user.
node deploy/deploy.mjs "$@" --stage
sleep 20
if ! places --release "$release" --full all || ! places --release "$release" --from r/ --full all; then
	echo "publish-site: a part of the new version does not arrive. The page of the old version stays up" >&2
	exit 1
fi
if [ -n "$test" ]; then id=
elif id=$(machine watch.yml -f "release=$release"); then
	echo "publish-site: the new content from GitHub's places https://github.com/$repo/actions/runs/$id"
else
	echo "publish-site: GitHub has no machine for the look from its places: only this PC and our hosts looked"
	id=
fi
[ -z "$id" ] || run_wait "$id" || { echo "publish-site: a part does not arrive at GitHub's places. The page of the old version stays up" >&2; exit 1; }

# Then the page.
node deploy/deploy.mjs "$@" --record "$dir/site-$run.json"
sleep 20
# An older version did not ask the host to leave its page alone.
if [ "$back" = 1 ]; then set -- --rounds 2; else set -- --page --rounds 2; fi
places "$@" || { echo "publish-site: THE PUBLIC SITE DOES NOT GIVE ALL FILES" >&2; exit 1; }

live=$(start live.yml ${test:+-f "url=$test"})
echo "publish-site: live test https://github.com/$repo/actions/runs/$live"
run_wait "$live" || { echo "publish-site: THE PUBLIC SITE FAILED its test. Go back to the last good run: scripts/publish-site.sh --back RUN" >&2; exit 1; }
if [ -n "$test" ]; then mkdir -p .work/test && cp "$dir/site-$run.json" .work/test/; else gh release upload content "$dir/site-$run.json" -R $repo --clobber; fi
echo "publish-site: $site passed in Chrome and Edge on Windows"

#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Bring a tested site to https://bunix.ajam.dev, from a PC that wrangler and
# gh know.
#
#   scripts/publish-site.sh [RUN]     RUN: a green run of site.yml on main.
#                                     Default: the newest one
#
# 1. The workflow compare.yml: later visits must be as quick and as reliable
#    as on the site that is up, and 20 new machines must run with no failed
#    unit. It also prints the first visit on a slow line, for information.
# 2. The artifact of the run: only a site that the run built and tested.
# 3. deploy/deploy.mjs: each file against the hashes of the release, the scan
#    for private names, the label "test version", the limits of the host, and
#    `wrangler deploy`. The content of earlier releases stays on the host.
# 4. The workflow live.yml: the public site in Chrome and Edge on Windows.
# Exit codes: 0 the public site passed, 1 a step failed, 64 usage.
set -eu

cd "$(dirname "$0")/.."
repo=PodUtils/bunix
[ "$#" -le 1 ] || { sed -n '3,18s/^# \{0,1\}//p' "$0" >&2; exit 64; }
run=${1:-$(gh run list -R $repo -w site.yml -b main -s success -L 1 --json databaseId --jq '.[0].databaseId')}
[ -n "$run" ] || { echo "publish-site: site.yml has no green run on main" >&2; exit 1; }
# shellcheck disable=SC2046
set -- $(gh run view "$run" -R $repo --json conclusion,headBranch,headSha,workflowName --jq '[.workflowName, .headBranch, .conclusion, .headSha] | join(" ")')
[ "$1 $2 $3" = "site main success" ] || { echo "publish-site: run $run is '$1' on '$2' with the result '$3', not a green site on main" >&2; exit 1; }
echo "publish-site: run $run, commit $4"

# start WORKFLOW [ARGS]: dispatch it, and print the id of its run.
start() {
	old=$(gh run list -R $repo -w "$1" -e workflow_dispatch -L 1 --json databaseId --jq '.[0].databaseId // 0')
	gh workflow run -R $repo --ref main "$@" >/dev/null
	for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
		sleep 5
		new=$(gh run list -R $repo -w "$1" -e workflow_dispatch -L 1 --json databaseId --jq '.[0].databaseId // 0')
		[ "$new" = "$old" ] || { echo "$new"; return; }
	done
	echo "publish-site: no run of $1 started" >&2
	return 1
}

id=$(start compare.yml -f "run=$run")
echo "publish-site: comparison https://github.com/$repo/actions/runs/$id"
gh run watch "$id" -R $repo --exit-status >/dev/null && good=1 || good=0
gh run view "$id" -R $repo --log | grep -o 'compare-site: .*' | grep -E 'visit|new machines|NOT GOOD' || true
[ "$good" = 1 ] || { echo "publish-site: the new site is not as good as the one that is up. Nothing is published" >&2; exit 1; }

dir=.work/publish/$run
if [ ! -f "$dir/site.tar" ]; then
	rm -rf "$dir"
	mkdir -p "$dir"
	gh run download "$run" -R $repo -n site -D "$dir"
fi
node deploy/deploy.mjs "$dir/site.tar" --commit "$4"

live=$(start live.yml)
echo "publish-site: live test https://github.com/$repo/actions/runs/$live"
gh run watch "$live" -R $repo --exit-status >/dev/null || { echo "publish-site: THE PUBLIC SITE FAILED its test. Publish the last good run again: scripts/publish-site.sh RUN" >&2; exit 1; }
echo "publish-site: https://bunix.ajam.dev passed in Chrome and Edge on Windows"

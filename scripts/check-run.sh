#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Is a run of GitHub Actions a green run of site.yml for a commit of main of
# this repository? It ran on main, or on `next` before the same commit went to
# main. A pull request from a branch with one of these names, or another
# workflow with the name site, must not pass.
#
#   scripts/check-run.sh RUN          prints the commit of the run
#   scripts/check-run.sh --next RUN   the commit can still be on `next` only: for
#                                     a comparison, never for a publication
#
# It needs gh. Exit codes: 0 yes, 1 no, 64 usage.
set -eu

repo=PodUtils/bunix
next=0
[ "${1:-}" != --next ] || { next=1; shift; }
case "${1:-}" in "" | *[!0-9]*) echo "usage: check-run.sh [--next] RUN" >&2; exit 64 ;; esac
got=$(gh api "repos/$repo/actions/runs/$1" --jq '[.path, .head_repository.full_name, .head_branch, .event, .status, .conclusion, .head_sha] | join(" ")')
sha=${got##* }
case "${got% *}" in
".github/workflows/site.yml $repo main push completed success" | ".github/workflows/site.yml $repo main workflow_dispatch completed success") echo "$sha" ;;
".github/workflows/site.yml $repo next push completed success")
	[ "$next" = 0 ] || { echo "$sha"; exit 0; }
	case "$(gh api "repos/$repo/compare/$sha...main" --jq .status)" in
	identical | ahead) echo "$sha" ;;
	*) echo "check-run: the commit of run $1 is not in main" >&2; exit 1 ;;
	esac ;;
*) echo "check-run: run $1 is not a green run of site.yml on main: $got" >&2; exit 1 ;;
esac

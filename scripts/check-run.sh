#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Is a run of GitHub Actions a green run of site.yml on main of this
# repository? A pull request from a branch with the name main, or another
# workflow with the name site, must not pass.
#
#   scripts/check-run.sh RUN      prints the commit of the run
#
# It needs gh. Exit codes: 0 yes, 1 no, 64 usage.
set -eu

repo=PodUtils/bunix
case "${1:-}" in "" | *[!0-9]*) echo "usage: check-run.sh RUN" >&2; exit 64 ;; esac
got=$(gh api "repos/$repo/actions/runs/$1" --jq '[.path, .head_repository.full_name, .head_branch, .event, .status, .conclusion, .head_sha] | join(" ")')
sha=${got##* }
case "${got% *}" in
".github/workflows/site.yml $repo main push completed success" | ".github/workflows/site.yml $repo main workflow_dispatch completed success") echo "$sha" ;;
*) echo "check-run: run $1 is not a green run of site.yml on main: $got" >&2; exit 1 ;;
esac

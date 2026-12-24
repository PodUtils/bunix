# SPDX-License-Identifier: 0BSD
# shellcheck shell=sh
# For scripts that wait for runs of GitHub Actions: `. scripts/gh-runs.sh`.
# GitHub gives a login 5000 requests an hour, for all its programs together. So
# there is one request in a minute at most; or none, if BUNIX_RUNS names a file
# that another program keeps up to date:
#   { "runs": [{ "repo": "bunix", "id": 1, "title": "", "path": "", "status": "", "conclusion": "", "branch": "" }] }
: "${repo:=PodUtils/bunix}"

# All newer runs, in that form.
runs_json() {
	if [ -n "${BUNIX_RUNS:-}" ]; then cat "$BUNIX_RUNS"; else
		gh api "repos/$repo/actions/runs?per_page=60" --jq '{runs: [.workflow_runs[] | {repo: "bunix", id, title: .display_title, path, status, conclusion, branch: .head_branch}]}'
	fi
}
# run_start WORKFLOW [ARGS of gh workflow run]: start it, and print the number of the run.
run_start() {
	started=$(gh workflow run -R "$repo" "$@" | sed -n 's|.*/actions/runs/\([0-9]*\).*|\1|p')
	[ -n "$started" ] || { echo "the run of $1 did not start, or this gh is too old to name it" >&2; return 1; }
	echo "$started"
}
# run_state RUN: "queued", "in_progress", "completed success", ... Nothing: not known yet.
run_state() {
	runs_json 2>/dev/null | node -e '
const r = JSON.parse(require("fs").readFileSync(0, "utf8")).runs.find((x) => String(x.id) === process.argv[1] && x.repo === "bunix");
if (r) console.log(r.status === "completed" ? `completed ${r.conclusion}` : r.status);' "$1" 2>/dev/null || :
}
# run_wait RUN: until its end. The answer is yes when it is green.
run_wait() {
	unknown=0
	while :; do
		state=$(run_state "$1")
		case "$state" in
		"completed success") return 0 ;;
		completed*) return 1 ;;
		# An old run is not in the list: ask for it alone.
		"") unknown=$((unknown + 1)); [ $((unknown % 5)) != 0 ] || case "$(gh api "repos/$repo/actions/runs/$1" --jq '.status + " " + (.conclusion // "")' 2>/dev/null)" in
			"completed success") return 0 ;; completed*) return 1 ;; esac ;;
		esac
		sleep 60
	done
}

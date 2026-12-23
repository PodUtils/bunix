#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Set up Git and start the watchers in the lead checkout.
#
# Usage:
#   sh scripts/session-start.sh [--no-watchers]
#   sh scripts/session-start.sh --run-watcher watch|runs
#
# On hosts that require explicit daemon tasks (Antigravity / Jules),
# start the checkout with --no-watchers (or default auto-detection) and
# run each watcher with --run-watcher as a daemon task. Set
# BUNIX_NO_WATCHERS=0 to force detached watchers or
# BUNIX_NO_WATCHERS=1 to skip them.
set -eu

mode=start
no_watchers=${BUNIX_NO_WATCHERS:-auto}
watcher_name=
while [ $# -gt 0 ]; do
    case "$1" in
        --no-watchers)
            no_watchers=1
            shift
            ;;
        --run-watcher)
            if [ $# -lt 2 ]; then
                echo "usage: sh scripts/session-start.sh --run-watcher watch|runs" >&2
                exit 64
            fi
            mode=run-watcher
            watcher_name=$2
            shift 2
            ;;
        -h | --help)
            sed -n '3,13p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            echo "usage: sh scripts/session-start.sh [--no-watchers | --run-watcher watch|runs]" >&2
            exit 64
            ;;
    esac
done

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$root"

umask 077
pin=cc4a4220b32d3f3b16a064f84db79b04ced8a630
watch_sha=9ee2ce5258d3887096aceef6bed2637034246062991d4e8958731f0d2bd4b433
ghread_sha=7239d751209580e8b0ed5bcbd31a8e3121e3f82b244cc20860a452a3f361b5b4
watch_test_sha=c5caafd2f934127b7409280b3fb3ade037b3fed87ffa025b25b5897c92ece46d
runs_sha=711cabb447208aba322fea8d106f6410e430b09cc2f4873849407e3c45ee41b7
watcher_dir=.work/podcrates-agent/$pin

fetch_watcher() (
    file=$1
    sum=$2
    cd "$watcher_dir"
    if printf '%s  %s\n' "$sum" "$file" | sha256sum --check --status 2>/dev/null; then
        exit 0
    fi
    if [ "${BUNIX_OFFLINE:-0}" = 1 ]; then
        printf 'session-start: missing or unverified watcher %s (offline)\n' "$file" >&2
        exit 1
    fi
    stage=$(mktemp "$file.XXXXXXXX")
    trap 'rm -f -- "$stage"' EXIT
    url=https://raw.githubusercontent.com/PodUtils/podcrates/$pin/scripts/agent/$file
    curl -qfsSL --proto '=https' --proto-redir '=https' --max-time 30 --retry 2 -o "$stage" "$url" </dev/null
    if ! printf '%s  %s\n' "$sum" "$stage" | sha256sum --check --status; then
        printf 'session-start: %s failed the SHA-256 check\n' "$file" >&2
        exit 1
    fi
    mv -f -- "$stage" "$file"
)

run_watcher_fg() {
    name=$1
    shift
    log=.work/$name.log
    lock=.work/$name.lock
    touch "$lock" || return 1
    if ! flock -n "$lock" true; then
        printf 'session-start: %s already runs. Log %s\n' "$name" "$log"
        exit 0
    fi
    printf 'session-start: %s runs in the foreground. Log %s\n' "$name" "$log"
    exec flock -nF "$lock" python3 -I "$watcher_dir/$name.py" "$@" >>"$log" 2>&1 </dev/null
}

if [ "$mode" = run-watcher ]; then
    [ "${BUNIX_OFFLINE:-0}" != 1 ] || { echo "session-start: watcher needs network" >&2; exit 1; }
    if [ "$(git rev-parse --absolute-git-dir)" != "$(git rev-parse --path-format=absolute --git-common-dir)" ]; then
        echo "session-start: the lead checkout owns the watchers"
        exit 0
    fi
    mkdir -p "$watcher_dir"
    case "$watcher_name" in
        watch)
            fetch_watcher ghread.py "$ghread_sha"
            fetch_watcher watch.py "$watch_sha"
            run_watcher_fg watch bunix --state .work/agent
            ;;
        runs)
            fetch_watcher ghread.py "$ghread_sha"
            fetch_watcher watch.py "$watch_sha"
            fetch_watcher runs.py "$runs_sha"
            run_watcher_fg runs --repo PodUtils/bunix --branch main --every 120
            ;;
        *)
            echo "session-start: unknown watcher $watcher_name (use watch or runs)" >&2
            exit 64
            ;;
    esac
fi

git config --local user.name Azathothas
git config --local user.email ajamx101@gmail.com
git config --local core.hooksPath .githooks
git config --local commit.gpgsign false

if [ "$(git rev-parse --absolute-git-dir)" != "$(git rev-parse --path-format=absolute --git-common-dir)" ]; then
    echo "session-start: the lead checkout owns the watchers"
    exit 0
fi

sync_main() {
    if [ "${BUNIX_OFFLINE:-0}" = 1 ]; then
        echo "session-start: offline; keep checkout and skip watchers"
        return 0
    fi
    tree_status=$(git status --porcelain) || return 1
    if [ -n "$tree_status" ]; then
        return 0
    fi
    upstream=refs/remotes/origin/main
    if ! GIT_TERMINAL_PROMPT=0 timeout 60 git fetch -q origin "+refs/heads/main:$upstream" </dev/null; then
        echo "session-start: could not fetch origin main" >&2
        return 1
    fi
    if [ "$(git symbolic-ref --short -q HEAD || :)" != main ]; then
        if ! git merge-base --is-ancestor HEAD "$upstream"; then
            echo "session-start: keep the checkout with local commits or incomplete history" >&2
            return 1
        fi
        if git show-ref --verify --quiet refs/heads/main; then
            git switch --quiet main || return 1
        else
            git switch --quiet --track -c main origin/main || return 1
        fi
    fi
    if ! git merge --quiet --ff-only "$upstream"; then
        echo "session-start: local main could not fast-forward" >&2
        return 1
    fi
}

mkdir -p "$watcher_dir"
exec 9>.work/session-start.lock
flock -w 30 9

status=0
sync_main || status=1
fetch_watcher ghread.py "$ghread_sha"
fetch_watcher watch.py "$watch_sha"
fetch_watcher watch_test.py "$watch_test_sha"
fetch_watcher runs.py "$runs_sha"
timeout 20 python3 -I "$watcher_dir/watch.py" --self-test </dev/null >/dev/null
timeout 20 python3 -I "$watcher_dir/runs.py" --self-test </dev/null >/dev/null

[ "${BUNIX_OFFLINE:-0}" != 1 ] || no_watchers=1
if [ "$no_watchers" = auto ]; then
    if [ -n "${JULES_SESSION_ID:-}${ANTIGRAVITY_APP_DATA_DIR:-}" ]; then
        echo "session-start: on this host, start watchers as daemon tasks so they survive past the turn"
        echo "session-start: sh scripts/session-start.sh --run-watcher watch; sh scripts/session-start.sh --run-watcher runs"
        exit "$status"
    fi
    no_watchers=0
fi

if [ "$no_watchers" = 1 ]; then
    echo "session-start: watchers skipped; run --run-watcher watch and --run-watcher runs as daemon tasks"
    exit "$status"
fi

start_watcher() {
    name=$1
    shift
    log=.work/$name.log
    lock=.work/$name.lock
    touch "$lock" || return 1
    if flock -n "$lock" true; then
        nohup flock -F "$lock" python3 -I "$watcher_dir/$name.py" "$@" \
            >>"$log" 2>&1 </dev/null 9>&- &
        for _attempt in 1 2 3 4 5; do
            flock -n "$lock" true || break
            sleep 1
        done
    fi
    if flock -n "$lock" true; then
        printf 'session-start: %s did not start. See %s\n' "$name" "$log" >&2
        return 1
    fi
    printf 'session-start: %s runs. Log %s\n' "$name" "$log"
}

start_watcher watch bunix --state .work/agent || status=1
start_watcher runs --repo PodUtils/bunix --branch main --every 120 || status=1
exit "$status"

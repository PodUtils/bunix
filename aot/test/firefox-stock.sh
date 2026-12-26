#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Run the stock release from the repository root on a measurement host.
set -eu
case "${1-}" in
    linux)
        test "$(uname -s)" = Linux || { echo "This run needs Linux." >&2; exit 1; }
        uname -v
        ;;
    edge) export FIREFOX_REQUIRE_EDGE=1 ;;
    *) echo "Usage: sh aot/test/firefox-stock.sh linux|edge nine|1|4|7" >&2; exit 64 ;;
esac
test "$#" -eq 2 || { echo "Give a platform and a visit group." >&2; exit 64; }
case "$2" in
    nine) count=9; FIREFOX_FIRST_ROUND=1 ;;
    1|4|7) count=3; FIREFOX_FIRST_ROUND=$2 ;;
    *) echo "Choose nine visits or the first visit of a group (1, 4, 7)." >&2; exit 64 ;;
esac
export FIREFOX_FIRST_ROUND
unset FIREFOX_GUEST_CPU FIREFOX_WORKER_SCHED FIREFOX_WORKER_PROFILE FIREFOX_BOX_CPU FIREFOX_RENDERER_CPU FIREFOX_TAB_MEMORY FIREFOX_SAMPLES FIREFOX_SAMPLE_UNTIL FIREFOX_DIAG FIREFOX_COMPARE_PACK
cpu_sample() {
    if test -n "${FIREFOX_CPU_PERCENT:-}"; then
        python3 aot/test/firefox_cpu.py "$1" --expect "$FIREFOX_CPU_PERCENT"
    else
        python3 aot/test/firefox_cpu.py "$1"
    fi
}
if test "$1" = linux; then cpu_sample before; fi
site=$(node tools/site-hash.mjs "${OUT:?set OUT to the public release directory}")
echo "Static site SHA-256 $site"
test "$site" = 43a782fb154e17e170907d66ca7f3380fb0627295a32fd2e187a945b1b19f3d7 || {
    echo "The static files differ from release three." >&2
    exit 1
}
node aot/test/firefox-start.mjs "$count" stock
if test "$1" = linux; then cpu_sample after; fi

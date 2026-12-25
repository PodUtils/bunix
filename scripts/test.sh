#!/bin/sh
# SPDX-License-Identifier: 0BSD
# The tests of the parts that need no kernel and no image. CI runs them on
# each push. scripts/setup.sh fetches their inputs.
#
#   scripts/test.sh [types|unit|sim|browser|relief|all]...   (default: types unit sim)
#
#   types    the patched SDK, its codec, and the types of each part
#   unit     the unit tests of each part, and the syntax of aot/
#   sim      the simulator of the disk: SIM_CASES cases (default 300) from the
#            fixed seed SIM_FIRST (default 1)
#   browser  the disk, and the limits of the look, in a real Chromium (CHROME)
#
#   relief   a real installation with the built site in OUT and the browser test environment
#
# Exit codes: 0 all passed, 1 a test failed, 64 usage.
set -u

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root" || exit 1
. ./scripts/cloud-env.sh
fail=0
bad() { echo "test: FAILED: $*" >&2; fail=1; }

sdk() { [ -s app/.work/sdk/id ] && [ -s app/.work/codec.wasm ] || app/build.sh sdk || { bad "the SDK does not build"; return 1; }; }

run_types() {
	rm -f app/.work/sdk/id
	sdk || return
	# Each directory with a tsconfig.json, so a new part cannot be forgotten.
	for p in */tsconfig.json; do
		node_modules/.bin/tsc -p "${p%/*}" || bad "types of ${p%/*}/"
	done
}

run_unit() {
	sdk || return
	for p in */test */test/unit; do
		ls "$p"/*.test.ts >/dev/null 2>&1 || continue
		# shellcheck disable=SC2086
		OUT=$root/app/.work node --test --test-reporter=dot $p/*.test.ts || bad "unit tests in $p/"
	done
	node bench/selftest.mjs unit || bad "bench/selftest.mjs unit"
	python3 - <<'PY' || bad "syntax of aot/"
import ast, pathlib
for f in sorted(pathlib.Path("aot").rglob("*.py")):
    ast.parse(f.read_text(encoding="utf-8"), str(f))
PY
}

run_sim() { node disk/test/sim.ts --cases "${SIM_CASES:-300}" --first "${SIM_FIRST:-1}" || bad "disk/test/sim.ts"; }

run_relief() { node app/test/relief.ts || bad "app/test/relief.ts"; }

run_browser() {
	[ -x "${CHROME:-}" ] || { bad "no Chromium: run scripts/setup.sh chromium, or set CHROME"; return; }
	node disk/test/browser/checks.ts || bad "disk/test/browser/checks.ts"
	node design/test/budget.ts || bad "design/test/budget.ts"
	if sdk; then node design/test/site.ts || bad "design/test/site.ts"; fi
}

[ "$#" -gt 0 ] || set -- types unit sim
for t in "$@"; do
	case "$t" in
	types | unit | sim | browser | relief) ;;
	all) run_types; run_unit; run_sim; run_browser; continue ;;
	*) sed -n '3,16s/^# \{0,1\}//p' "$0" >&2; exit 64 ;;
	esac
	echo "test: $t"
	"run_$t"
done
[ "$fail" = 0 ] && echo "test: pass"
exit "$fail"

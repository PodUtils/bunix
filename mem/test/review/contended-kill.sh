#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Run a product kill test while the memory suite competes for the same CPU.
# Set OUT, WORK, TEST_WORK, NODE_PATH_DIR and CHROME as for app/test/again.ts.
# Extra arguments go to again.ts, for example --save-delay 2000.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
: "${OUT:?set OUT to the product site}" "${TEST_WORK:?set TEST_WORK to a directory on disk}"
mkdir -p "$TEST_WORK"
logs=$(mktemp -d "$TEST_WORK/contended-kill-XXXXXX")
codec=$(node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
const root = resolve(process.env.OUT);
const read = path => JSON.parse(readFileSync(join(root, path), "utf8"));
const release = read(`c/${read("site.json").release}/release.json`);
console.log(join(root, "c", release.systems[release.system].runtime));
JS
)
test -s "$codec/codec.wasm"
printf 'Test logs: %s\n' "$logs"
setsid timeout --kill-after=5s 20m bash -c '
	set -eu
	export OUT="$1"
	logs=$2
	while true; do
		if node --test --test-force-exit --test-timeout=120000 mem/test/*.test.ts mem/test/*.test.mjs >"$logs/memory.log" 2>&1; then
			echo passed >>"$logs/memory-runs.log"
		else
			echo failed >>"$logs/memory-runs.log"
			exit 1
		fi
	done
' bash "$codec" "$logs" &
load=$!
cleanup() {
	kill -TERM -- "-$load" 2>/dev/null || true
	wait "$load" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
node app/test/again.ts kill --rounds 20 --quiet 8 --timings "$@" | tee "$logs/visits.log"
if ! kill -0 "$load" 2>/dev/null; then
	echo "The competing workload ended before the visits."
	tail -n 20 "$logs/memory.log"
	exit 1
fi

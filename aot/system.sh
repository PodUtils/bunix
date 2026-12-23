#!/bin/bash
# SPDX-License-Identifier: 0BSD
# The pack of a whole image, with the arguments that this script always had:
#   UNKERNEL=DIR LLVM=DIR/bin system.sh IMAGE.erofs ROOT OUT
# make.sh does the work and has more options.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
[ $# = 3 ] || { sed -n '3,6s/^# \{0,1\}//p' "$0" >&2; exit 64; }
exec "$here/make.sh" --name "${NAME:-web-arm64-base}" --image "$1" --root "$2" --words "${WORDS:-50000}" --workload "${WORKLOAD:-boot,shell}" \
	--jobs "${JOBS:-$here/test/jobs.tsv}" --kernel "${BUNDLE:-$UNKERNEL/vendor/build/bundle/unkernel.wasm}" "$3"

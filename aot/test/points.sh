#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Stop one random program at each point: slices of 1 to N words, then an
# interrupt after each number of polls from 1 to N. A run that takes longer
# than 100 seconds counts as different.
# usage: points.sh HARNESS DIR SEED N    (LLVM and UNKERNEL are set)
set -e
here=$(cd "$(dirname "$0")/.." && pwd)
harness=$1 dir=$2 seed=$3 n=$4
mkdir -p "$dir"
python3 "$here/test/gen.py" "$seed" "$dir/guest"
python3 "$here/aot.py" --test -j2 -o "$dir/pack" "$dir/guest"
bad=0 k=1
while [ "$k" -le "$n" ]; do
  for s in $((1048576 + k)) $((2097152 + k)); do
    if ! timeout 100 node --experimental-wasm-branch-hinting "$here/run.mjs" --pack "$dir/pack" --scatter --chaos --lockstep $s \
      "$harness" "$dir/guest" > "$dir/log" 2>&1 ||
       ! grep -Eq '^\[lockstep\] [0-9]+ events, [1-9][0-9]* instructions, identical$' "$dir/log"; then
      bad=$((bad + 1))
      echo "seed $s:"
      tail -8 "$dir/log"
    fi
  done
  k=$((k + 1))
done
echo "program $seed: $((2 * n)) runs, $bad different"
[ $bad = 0 ]

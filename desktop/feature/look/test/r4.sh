#!/bin/bash
# r4.sh NAME... : the small desktop in both modes and both scales (in look-dev)
for m in light dark; do for s in 2 1; do bash /look/native/r1.sh $m $s "$@"; done; done; touch /look/parts2/round.done; sync

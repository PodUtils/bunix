#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# r4.sh NAME... : the small desktop in both modes and both scales (in look-dev)
for m in light dark; do for s in 2 1; do bash /look/native/r1.sh $m $s "$@"; done; done; touch /look/parts2/round.done; sync

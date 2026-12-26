# AOT pause after the beta

This branch tests whether an optional ARM64 pack cuts the first Firefox
dock click to a visible toolbar by one third. The goal is open.
The timing series used 0e015539. This branch also holds the diagnostic
commits through 82816bb1. The project is paused. No new orders are due.

## Proven

- The handover records three public stock visits per share on main.
  First toolbar medians were 76.595 s at 100% and 80.384 s at 50%.
  The raw stock receipts are missing here. REPORT.md gives their digests.
- The only returned eager comparison was at 57%, one pair. It took
  67.587 s with stock and 59.753 s with the 3812012-byte candidate.
  It cannot score either target. No target-quota candidate median exists.
- On hosted Linux kernel #1.646fc802, both stock process traces exited 0.
  Run python3 .own/keep/aot-guest-cpu/verify.py with confirmed.log from
  that folder and .own/keep/aot-ranking/guest-worker.log. First toolbar:
  3554 parent ticks, 3256 lead thread ticks, 4156 live process ticks.
  No scan through the toolbar identified a process named Preallocated.
- node aot/test/firefox-guest-cpu-test.mjs checked the process fields and
  printed “The off setting ran no scan.” Python compilation, Node syntax,
  four pair reader tests and five cost reader tests passed.
- A fresh installation created startupCache.8.little (4262971 bytes).
  The cache-off control used a second fresh installation. After moving
  the profile aside and booting from disk, zero of six Firefox processes
  mapped its donor file at the toolbar and zero of eight at page paint.
  Command: bash .own/keep/aot-cache-trial/run.sh control. Exit 0.

## Unfinished

The retained-cache arm stopped at the pause. Exit 1 is intentional.
There is no paired cache result, main timing or transferable cache.
The parent thread is a candidate for more study. Its ticks cannot
identify the cause of the main-host wait. Keep the product at stock.
Keep the scratch cache scripts and these notes out of a release.

## Resume only after the pause ends

First inspect .edge for the terminal results of aot-r3-eager-100-pair-1
and aot-r3-box-unpack-50-r2. Both were collected. Do not duplicate
them. Six valid matched pairs are needed. See ASKS.md for the command
and REPORT.md for the quota checks, trial order and earlier controls.
Review the commit and queue before starting a new dispatcher.
For the cache study, keep control.log. Run only the missing arm:
timeout 900 bash .own/keep/aot-cache-trial/run.sh retain
Then run its verify.py with control.log and retain.log, in that order.
Compare the mapped file and bytes before buying a timing slot.
The private wip snapshot keeps the scripts, report and logs in .own/keep.

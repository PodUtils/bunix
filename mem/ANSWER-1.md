# Busy TCP connections and saved memory

Continuous traffic could prevent the page from scheduling a save. On b492b89 and 6657dea, traffic kept `quietSince` at `null`. The planner returned before it could request a `keep`. In ten simulated minutes with one sample every 500 ms, it requested zero saves. An explicit `keep` could still freeze, save and resume the guest in the same worker.

Commit `3942efa0` introduced a separate failure in `release()`. A frame that arrived while the guest was frozen could cancel both `compact()` and `suspend()`. The original `mem/test/net.ts` failed at `machine.compact()` on **both b492b89 and 6657dea** with `save-cancelled: something needs the guest`. The two revisions have identical VM, planner, saver and network test files.

Commit `e1299d95` repairs both network paths. Sustained traffic can trigger a running checkpoint. A network frame permits release. A page event takes priority over a pending frame, cancels release and lets the guest receive the queued input. Compaction within one tab retains the host network queue. A second tab restores the saved guest and opens a new host link.

## Verification

The historical runs and the repaired checkout used Linux, Chrome for Testing 161.0.8219.4, the same set5 kernel and root image, and fresh persistent browser profiles. The launcher started Chrome directly because the host has no user service manager. The test assertions were unchanged. The binary files from the historical release pin were unavailable.

| Checkout | Busy TCP test | Stopped-task stress test |
| --- | --- | --- |
| b492b89 | First compaction refused | |
| 6657dea | First compaction refused | |
| e1299d95 | Five compactions, 1,380 ordered response lines, key delivered once, second tab resumed | Failed in round 1. Compaction succeeded when the test expected `task-stopped`. This test sent `SIGSTOP` without confirming the stopped state. |
| 7927fd8 | Five compactions, 1,071 ordered response lines, key delivered once, second tab resumed | All nine rounds passed. The test confirmed the stopped state before each expected refusal. The last sample recorded 13 fork rounds and 127 file iterations. |

On 7927fd8 the ten-minute simulation requested five checkpoints. The first came at 0.5 seconds and subsequent checkpoints came every 120 seconds. In the browser, the scheduled checkpoint wrote a nonempty save during the transfer. The stopped-task test checked the error code, the shell name and PID pattern, and progress after `SIGCONT`.

All 14 planner tests passed on 7927fd8. `bash /kit/test.sh types mem app` exited 0, including 143 memory tests. `mem/REPORT.md` records the subsequent product park, browser recovery and performance tests, including the Linux kill during an unfinished freeze.

## Repeat on clean main

On clean main at `d868f56d`, `mem/test/net.ts` received 1,008 ordered response lines on one TCP connection across five compactions. It passed the scheduled keep, key delivery during release, and suspend and resume in a second tab. `mem/test/stress.ts 9` passed all nine rounds. The last sample recorded 12 fork rounds and 155 files. Both tests used set5 and the product Chromium launcher. The job exited 0.

On the joined checkout at 95953626, hosted Linux repeated both tests with
set5 and the product Chromium launcher. The TCP test received 771 ordered
lines across five compactions. The scheduled keep, key during release,
and suspend to another tab passed. All nine stress rounds passed. The last
sample recorded 14 fork rounds and 171 files. Both commands exited 0.

On hosted Linux at `c386bb12`, the joined TCP test received 1,781
ordered lines on the connection across five compactions. The scheduled
keep, key during release, and suspend to another tab passed. All nine
stress rounds passed. The final sample had 12 fork rounds and 125 files.
Both commands exited 0 with set5 and the product Chromium launcher.

On clean main at bb7a1a4d, mem/test/net.ts received 1162 ordered
response lines on the same TCP connection through five compactions.
It passed keep, key delivery during release, and transfer to another
tab. The run of mem/test/stress.ts 9 passed all nine rounds. The final
sample had 12 fork rounds and 139 files. The job exited 0. An earlier
clean run at 09678f04 missed the 1500 ms refusal limit in round zero.
The limit and the refusal checks were identical in both runs.

## Explicit save during a transfer

The quiet-time check already existed at bebb74fc. The guest cleared
`quietSince` when the frame count rose. The planner then returned before
checking whether a running save was due. The later release check at
3942efa0 also refused compaction when a frame arrived.

The explicit page operation `Session.secure()` had a separate fault.
If a frame interrupted park, each retry could ask to park again. The
network case in the saver unit test returned `snapshot-old` with the
original code. The repair takes a running checkpoint after that refusal.
It then checks the disk and pending input after the requested interval.
The job, network and page-event cases all pass on hosted Linux.

## TCP after handover

On hosted Linux `#1-e426d0d6 SMP Mon Nov 30 11:56:00 UTC 2026`,
Chrome for Testing 161.0.8219.4 and set5 repeated the first compaction
failure on b492b89 and 6657dea. In 600 simulated seconds, each planner
requested zero checkpoints. The joined planner requested five.

With the joined runtime at 1b266e11, the browser received 669 ordered
lines through five compactions. A key cancelled release and reached
the guest once. A second tab resumed the guest while the source tab
was open. After the source tab closed, the guest sent 73 on a new TCP
connection and received a reply with sum 73. All nine stress rounds
and the types, memory and app gate passed on the same runtime.

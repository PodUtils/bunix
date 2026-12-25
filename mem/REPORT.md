# Saved memory and later visits

## First save after a return

Clean main interrupted the first save after resume in a tab with no user input.
Each run used one fresh profile and checked a synced file on the next visit.

| Revision | Command | Result |
| --- | --- | --- |
| 6317a2c33bd7 | `node mem/test/return-close.ts close head-write` | The guest resumed. The synced file and the tmpfs marker matched. Zero dialogs. Exit 0. |
| 8d18cbafb23b | `node mem/test/return-close.ts reload sealed` | The guest cold-started with `snapshot-old`. The synced file matched. Zero dialogs. Exit 1. |

In the reload case the disk had generation 188520213. The saved RAM required
128402563. The test stopped at the resume assertion before reading tmpfs.
The two trials used different revisions and save steps. R7 remains open.

## Retained disk points

Commit 7b8b8ec1 checks the other retained RAM heads after a disk point
refusal. Commit 235dba6d records the generations in the previous RAM
head and the new seal before the interruption. It checks both the synced
file and tmpfs on the next visit, including when the kernel cold-starts.

| Machine | Command | Result |
| --- | --- | --- |
| Hosted Linux | `OUT="$PWD/.own/tmp/mem" node --test mem/test/disk-points.test.ts mem/test/pair-cuts.test.ts` | 13 passed. The two-disk model checked 30 reopens. Three power cuts exposed premature publication. All three recovered the older complete pair. |
| Hosted Linux, 7b8b8ec1 | `bash /kit/test.sh types mem app` | 198 memory tests passed. The full gate exited 0. |
| Hosted Linux, test fixture in 235dba6d | `node mem/test/return-close.ts reload sealed` | Previous generations [0, 94995838]. Sealed generations [0, 164207746]. The result was booted, snapshot-old, file true, ram false, dialogs 0. Exit 1. |

The production disk has no durable point to open after this write.
The hosted run used the joined page and set5, without storage or CPU
throttling. The 200 interrupted saves, the slow profile, and 40 Edge
closes remain open. Retained disk space and runtime costs are unmeasured.

## Retained RAM and disk verification

Clean main at `e35dfa86` ran `bash /kit/test.sh types mem app`. It reported
204 memory tests passed and exited 0. The run included these checks.

| Case | Result |
| --- | --- |
| Restored disks from different generations | The reader refused the mixed set. It loaded the retained RAM when both disks matched. |
| First save after importing two real disk packs | The storage model interrupted each of 11 RAM operations with a kill, a power cut and a full drive. All 33 reopens recovered RAM. Each check read the imported disks and the original disks. |
| Recreated alternate RAM file | Before directory sync, the old save survived a cut. After sync and proof, the new save survived. All restored pages matched. |

The production Chromium reload still cold-started at the first disk seal
on hosted Linux at `5daeba92`. The synced file survived. The tmpfs file
was absent. The repaired name barrier and retained-head selection do
not supply the missing production disk maps.

At `c386bb12` on hosted Linux, `bash "$KIT/test.sh" types mem app` exited 0
with 205 memory tests passed. The 500-second runs of `mem/test/saves.ts`
passed 638 cases from seed 800000 and 644 cases from seed 970000 with
`NAMES=1`. A queued close had previously failed with `DiskInUseError`.
The worker now waits for the RAM files to close before it reports release.

On the same hosted checkout, the six-second controls from seed 800000
detected all four planted faults. Plants 1, 3 and 4 failed the integrity
check in 12, 14 and 15 cases respectively. Plant 2 reported damage on
load in all seven cases. These controls are separate from the two
500-second runs.

## Recovery under traffic

`mem/ANSWER-1.md` records the historical reproductions. Continuous TCP traffic could prevent a scheduled checkpoint on both b492b89 and 6657dea. It could also cancel release after a successful freeze. The integrated repair passed the TCP test, including five compactions, input during release, and suspend followed by resume in a second tab. The integrated stress test passed all nine rounds.

## Recovery after a command

A running checkpoint lets Linux write to its disk again. If the browser dies after such a write, the saved RAM and disk no longer agree. The disk generation check correctly refuses that save.

Two planner tests failed on 6de1560 when a quiet guest could park after a running save or a short burst of work. Commit ad1cd4c8 handles both cases. A separate product trace showed a page program occupying the guest until the input checkpoint was overdue. When that program finished, the worker had no current job list. The page saved and resumed the guest. A later disk write invalidated the save before the kill.

The scheduled checkpoint now asks the guest for its jobs in that interval. An idle guest parks. A job or a network frame gets a running save. A new page session or new input takes priority. The regression failed before f486810a for a quiet sample with a pending job list. A second regression failed before 8b16299f when a page session ended with no quiet sample. The job, traffic and page-session controls passed.

| Checkout and test | Result |
| --- | --- |
| `origin/wizard` a65551b, HTTP 503 from the first prompt | Full park test passed. First park took 2,620 ms. |
| Integrated memory code before the new checkpoint change, same fixture | Two full park tests passed. A separate kill series lost the shell on visit 19. |
| 8b16299f with the page branch in the test checkout, same fixture | Full park test passed. First park took 1,915 ms. A sleeping user job completed. |
| Final integrated Linux build, eight seconds from the acknowledged command to browser kill | All 20 visits resumed the same shell, terminal text and file. All 20 guests parked within 6,159 ms. |
| Same build with other tests consuming its CPU allowance | On the third kill the guest was still freezing. The next visit cold-booted and lost the shell variable. The test ended there. |

The Linux comparison used Chrome for Testing 161.0.8219.4. Both page builds used the same set5 kernel, image, golden machine, restore ABI and 384 MiB guest. The runner allowed 57 ms of CPU per 100 ms and 5 GiB of memory. Its 2 GiB per-file limit interrupted the page's 4 GB free-space probe. Both product tests used a 1.5 GB Chromium origin quota. The test deadlines and recovery assertions stayed in force.

## Checkpoint review

A newly reopened busy guest could go ten minutes without a checkpoint. With no key, traffic or quiet CPU sample, the planner required a previous save before scheduling its first periodic keep. The input and traffic controls each produced five keeps. Commit 69bc9d4c starts the first interval at the first sample. The repaired planner made five keeps at two-minute intervals. In a real product run with a six-second test interval, the unchanged build made zero keeps. The repaired build made three in 48 samples. The same guest job advanced from 6,000 to 404,000 without input, traffic, park or a quiet sample.

The startup handover test edit also replaced the delayed network-wake assertion in another test. A planted recurring callback passed the weakened assertion. Commit 80791cf5 restores a full minute of observation. The healthy callback ran once. The plant ran 21 times and failed the test.

A separate Chromium product check held the guest parked for 301 seconds, then sent one UDP datagram through the bundled product network stack. The machine reported one network wake. The subsequent guest command caused one event wake. Exactly one guest resume operation completed. After the guest parked again, a further 60 seconds produced no additional wake or resume. The live shell retained its variable.

The original Linux loss under CPU contention is genuine. An idle run and a passing unit gate cannot establish recovery from that kill. The revised planner queries the guest when a page program releases it or when its first idle sample arrives before its job list. If a running checkpoint later loses its disk match, the scheduler can check once more for park. Live jobs, active page sessions, traffic, the write budget and the retry delay still constrain those decisions.

A matched control adds a two-second wait after disk sealing, before frozen RAM reaches storage. The memory suite competes for the same CPU. The host initiates the kill independently of page replies.

| Linux product | Outcome under the injected delay |
| --- | --- |
| Unchanged scheduling, build c14778116ec6 | Four visits recovered. On visit five the page last observed freezing at 7,901 ms. The host initiated the kill at 8,001 ms. Reopen reported `snapshot-old` and lost the shell variable. The series stopped. |
| First-idle check, build 980a9bdcdf4c | All 20 visits restored the live shell, file and saved text. The latest completed park was 7,917 ms after the command. |

The same baseline also passed a separate 20-visit run with CPU contention alone. On the final production runtime from 8b3aeec5, the maintained contention driver recovered 20/20 with ordinary storage. The host initiated the kills at 7,999–8,002 ms. All 20 live shell answers, saved terminal markers and guest files passed. Navigation to the live shell took 2,789–4,685 ms, median 3,747 ms, on the contended Linux runner.

The same production runtime recovered 19/20 with the extra two-second storage delay. On visit 20 the guest was freezing at 7,997 ms. Its last sample contained both a quiet CPU interval and a recent traffic interval. The host initiated the kill at 8,000 ms. The next visit reported `snapshot-old` and the original shell variable was missing. The competing memory suite completed two passes.

Commit f3478db1 distinguishes a completed traffic burst from a continuing transfer. When the CPU is quiet and the observed frame counter has stayed unchanged for the first quiet interval, the saver can ask the guest for a fresh job list. This test covered the first decision after a page program ended. A later idle decision could still park during slow traffic. Before the repair, the stationary-counter regression froze and resumed instead of parking. Both cases passed afterward.

On build 85cffd447637 the same two-second storage delay, competing memory suite and eight-second host timer recovered **20/20 shells, screens and files**. All 20 guests parked within 6,899 ms. The live shell answered in 2,291–4,006 ms after navigation, median 3,602.5 ms. The ordinary-storage repeat on this exact build also recovered **20/20**, with a median live shell time of 4,002 ms and a range of 2,999–4,706 ms. The kernel, root image, golden guest, memory size and restore ABI matched the failing control. The disk-generation guard and snapshot validation code were unchanged.

Reported passes apply to their measured load and storage conditions. Neither test permits resuming old RAM against a newer disk.

Two private page changes were tested and left out of the release. Starting the health check immediately after a successful park woke the guest and allowed a disk write. That variant lost the shell on visit two. Deferring the health check until wake recovered 20/20 in the delayed-storage trial, but it ran the health check before the required resume hook after explicit sleep and wake. The production page keeps its original hook order.

### Measured cost of the current automation switch

Run `node mem/bench/automatic.ts` on the built product with `OUT`, `TEST_WORK`, `NODE_PATH_DIR` and `CHROME` set. Build 85cffd447637 used the same 384 MiB golden guest and the same command in four fresh profiles. The order was off, on, on, off. Each profile fetched the whole image and then stayed idle for twelve seconds.

| Measurement | Automation off | Automation on |
| --- | ---: | ---: |
| HTTP payload per profile | 211,977,934 bytes | 211,977,934 bytes |
| Runtime payload within that total | 698,976 bytes | 698,976 bytes |
| Distinct response paths per profile | 211 | 211 |
| First command answer after the setup click, two samples | 15,867 and 17,158 ms | 15,186 and 18,351 ms |
| Whole-browser RssAnon above blank, two samples | 399.1 and 400.0 MiB | 398.9 and 400.4 MiB |
| Logical bytes in both snapshot files | 0 and 0 | 26,114,685 and 29,291,101 |
| Guest state at the end of the idle interval | Running in both profiles | Parked in both profiles |

Both off profiles created two empty OPFS files and logged zero scheduled saves. The on profiles logged one and two saves respectively. Logical file length excludes filesystem metadata. The two samples per setting do not resolve a startup or RAM penalty. The equal payloads show that disabling automation does not remove code from the current release bundle.

## Time to resume

Windows Edge 159.0.4402.55 recovered **20 of 20 killed-browser visits on the reviewed b72eb1d tree**. Every visit restored the shell variable, terminal text and guest file. Navigation to the live shell answer took **773–944 ms, median 813.5 ms**. All 20 guests parked within 5,148 ms of the acknowledged command. The independent host timer initiated the kills at eight seconds. The browser asked no questions. [Reviewed Windows run](https://github.com/PodUtils/bunix/actions/runs/51533197850)

The earlier 8b16299f tree recovered 20/20 visits in 827–914 ms, median 874.5 ms. The c15c299 baseline also recovered 20/20, median 886 ms. All three measurements restarted the browser. [Earlier Windows run](https://github.com/PodUtils/bunix/actions/runs/51514105760)

The Linux figures below use the integrated 8b16299f product. Each cell gives the median in milliseconds. Document, lock and shell times start at navigation. The screen column records when the harness found the saved prompt after `waitRunning()` returned. The prompt might have been visible earlier. First paint was not measured. The other columns measure durations and can overlap. The compile column gives the longest main-thread streaming compile call on each visit. The restore duration includes frame reads and unpacking.

| Visit | Recovered | Document | Lock | Compile | Worker | Open | Restore | Read | Unpack | Screen | Shell |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Kill after eight seconds | 20/20 | 460 | 817 | 599 | 497 | 127 | 298 | 11 | 138 | 2,400 | 2,551 |
| Suspend, kill, warm files | 4/4 | 446 | 753 | 593 | 440 | 115 | 279 | 36 | 93 | 2,232 | 2,339 |
| Suspend, kill, discard file cache | 4/4 | 471 | 821 | 635 | 484 | 144 | 260 | 44 | 77 | 2,352 | 2,451 |

The Linux shell missed two seconds in all 20 kill visits. The cache-discard test used `POSIX_FADV_DONTNEED` on the closed profile's storage and the site. A physical PC restart remains unmeasured. `mem/bench/restart.ts prepare` creates a separate profile and suspends a marked guest. After a normal restart, `mem/bench/restart.ts check` requires a different host boot time, the same site and origin, the original shell variable and the file. Preparation and same-boot refusal passed locally.

The diagnostic harness can also report Chromium's Element Timing `renderTime` for a visible terminal span containing the entire restored command marker. In the 19 recovered visits of the delayed 8b3aeec5 run, this paint took 2,401–4,293 ms from navigation, median 3,605 ms. This measures the marker, not the entire terminal. The older screen-column observations have no corresponding paint measurement.

## Memory choices for the wizard

The setup owner maintains the catalogue format. The following entries describe existing behavior and outstanding integration work. A missing measurement or off-path test remains open.

| Name and purpose | Measured cost | Current default | Needs | Conflicts | Removal | On and off test status |
| --- | --- | --- | --- | --- | --- | --- |
| Automatic checkpoints save running programs for a later visit. | `node mem/bench/automatic.ts` measured 26,114,685 and 29,291,101 logical snapshot bytes on, zero off. Both settings downloaded the same runtime. See the matched measurements below. | On when the system supports save and session automation is enabled. | Snapshot support, writable browser storage and matching disk generations. | A full drive or a failed durability check can prevent a checkpoint. | Disabling automation stops scheduled and close-time saves. Explicit saves remain available. The removal policy for an existing checkpoint needs a catalogue decision. | The session test checks both settings for idle and close-time saves. Fresh Chromium profiles confirm the snapshot file sizes. Persistent wizard refusal and zero feature resources remain unverified. |
| Park when idle saves the guest and pauses it until a key, page command or network frame needs it. | The offline parked browser used 579.7 MiB summed RssAnon in the reported 384 MiB guest run. This is whole-browser use. Isolated download, disk and start costs remain unmeasured. | The automatic planner selects it after a safe idle check. | Checkpoints and a current guest job check. | A running user job or a page program holding guest pipes prevents an automatic park. | A parked guest can thaw with its programs and files intact. Independent wizard removal remains unimplemented. | On tested with HTTP 503, keyboard input and a real network wake. Independent off-path test remains open. |
| Sleep when hidden releases the guest's RAM after a long hidden interval. | Sleep returned 322.3 MiB in the Linux park-to-suspend measurement. Isolated download and disk costs remain unmeasured. | The planner's default interval is ten minutes on a hidden page. | A durable checkpoint and a successful release proof. | A job that needs to run prevents automatic sleep. | Wake restores the same guest when its disks match. Disabling automatic sleep must preserve explicit user files and programs. | Hidden sleep and wake are covered by the saver tests. Independent wizard refusal remains unverified. |
| Renew the worker returns unused memory while Linux continues in a replacement worker. | One TCP connection survived five worker replacements. Per-choice download, disk, memory saving and start cost on target PCs remain unmeasured. | The planner selects renewal when estimated reclaimable memory and its time interval justify it. | Checkpoint, release and restore with the same kernel and disk state. | A stopped task on an unsupported kernel or a failed proof can prevent renewal. | Disabling automatic renewal should leave the current guest running. | Compaction and continued input are tested. Independent wizard refusal remains unverified. |

## Storage faults

Two 500-second runs of `mem/test/saves.ts` passed 569 cases on the 7927fd8 checkout. Seed 800000 passed 291 cases. Seed 970000 with `NAMES=1` passed 278. The four controls detected their injected faults in 3/3, 3/3, 3/3 and 2/2 cases respectively. They detected an older save, a damaged frame, mixed frame writes and missing frame data.

The root types, memory and app gate passed with 143 memory tests. One later concurrent app run failed the assertion that a late pack reaches the running machine. That assertion passed in isolation. The complete publication gate then exited 0 with one Node test file running at a time. The test deadlines and assertions were unchanged.

The integrated suite exposed a test image that ignored the abort signal for a completed background read. Commit 27328eb1 repairs the fixture. The original assertion still requires background reads to yield after thaw. The full gate on the final integrated saver passed with 157 memory tests. The source line and licence checks passed.

## Idle machine

One Linux product run sampled every browser process above a closed, restored guest profile. The offline guest stayed parked for the entire sample. Its shell variable survived a subsequent suspend and wake.

| State | Summed RssAnon | CPU time over ten seconds |
| --- | ---: | ---: |
| Blank browser | 186.8 MiB | 40 ms |
| Parked machine | 579.7 MiB | 390 ms |
| Suspended machine | 257.4 MiB | 320 ms |

Suspending the parked machine returned 322.3 MiB in this run. The CPU figures count processes present at both ends of each interval and include the browser and page. The result does not establish zero idle CPU use.

## Search and memory comparison

The comparison used fresh persistent profiles in bunix, SDK, SDK, bunix order. Both arms used the set5 kernel and image, 512 MiB guest RAM and a 9 MiB code cache. The plain SDK attempt exited before its first shell answer. The comparison SDK used only the pack-interface patch for set5 and loaded no packs. Each guest ran the same three searches twice. The counts were 1,096, 654 and 637. A separate Python scan confirmed all three after the memory sample.

| Median of two profiles per arm | bunix | Comparison SDK |
| --- | ---: | ---: |
| Navigation to first shell answer | 20,801 ms | 17,632 ms |
| Second search | 3,848 ms | 4,488 ms |
| Summed browser RssAnon after search, above blank | 812.3 MiB | 861.9 MiB |

The cold start penalty reproduced. The repeated-search penalty and the extra 60 MiB after jobs did not reproduce with these inputs. Both arms retained about 418 MiB of guest page cache after the searches. These two samples per arm do not establish a general performance difference.

An additional boot trial changed only the root-image adapter on the comparison SDK worker. The HTTP adapter used eight requests. The bunix cached adapter used 13. Both read exactly 21,270,528 bytes before the shell answered. The two cached starts took 585 and 1,611 ms longer than their paired HTTP starts. A separate full bunix boot timed out after 30 seconds waiting for the guest terminal service.

Deferring the guest helper in a disposable worker gave first-shell times of 22,524 and 21,207 ms. The ordinary worker took 20,928 and 20,979 ms. The production worker still starts the helper promptly.

Increasing the contiguous read limit from 4 MiB to 8 MiB reduced cold-boot image requests from 14 to 11. The larger limit took 17,202 and 18,015 ms to the shell. The default took 18,024 and 16,219 ms. The larger limit gave no repeatable speed gain. The production read limit and guest page cache are unchanged.

## Park on the joined branch

The joined planner at be6dfa3f distinguishes a running checkpoint from
a park. A short CPU burst can reset the idle sample. It does not restart
the full delay after every wake. The job check still protects a running
program. The two tests in plan.test.ts failed with the planner from
6de1560 and passed with the joined planner on hosted Linux.

On Windows with Edge 159.0.4402.55 the 805b86f tree passed these checks.

    node app/test/e2e.ts tabs refuse park
    node app/test/again.ts kill --rounds 20 --quiet 8 --limit 2000 --timings

The park case took 77 s. All 20 visits parked before the kill. The
slowest park took 4452 ms. All 20 recovered the file, shell variable and
saved terminal text. The shell answered in 615 to 695 ms, median 657 ms.
The run exited 0. [Windows run](https://github.com/PodUtils/bunix/actions/runs/51627678814)

afa8f152 adds the --require-park option. A control on hosted Chromium
reported a running guest in its last sample. The return recovered all
three items. The test printed "PASS kill: 1/1" and "FAIL park: 0/1".
It exited 1. The ordinary cold park case passed. The hosted types,
memory and app check exited 0 with 205 memory tests.

## Interrupted first save on return

On clean main at afa8f152, the following command interrupted a returned
guest after the disk seal and before the first RAM write.

    PAIR_TRACE=1 node mem/test/return-close.ts reload sealed

The synced file survived. The tmpfs marker was absent. The guest booted
with snapshot-old and the browser showed zero dialogs. The trace counted
63 disk requests after the first 200 ms. The first 24 recorded requests
overlapped the resume hook. The issuing processes are unknown.
The test exited 1. The production disk still lacks a durable block map
for the previous RAM. A new protected write must stay on the live disk.

### For the page engineer

f9b76176 builds tools/pair-worker.js with the test archive. c0e0bfe2
serves it when the runner has no SDK source. On hosted Linux the close
test reached the seal using the archive alone. It kept the synced file,
lost the tmpfs marker and exited 1.

## Clean main park result

On clean main at bb7a1a4d, with one CPU and a Chromium origin quota
of 1.5 GB, app/build.sh built set5 and its golden guest. The packer
omitted feature metadata that identified a different image. The full
park case passed in 101 s. The run of again.ts with --require-park,
--rounds 20, --quiet 8 and --timings returned EXIT 0. All 20 guests
parked within 6229 ms. All 20 resumed with the same file, terminal text
and live shell variable. Zero dialogs appeared.

The following medians use the 20 visits. The document, lock, text paint
and shell times start at navigation. The other times are durations.
Compilation uses the longest streaming compile call on each visit.
Some operations overlap. The clean-main shell took 2348 to 3181 ms.

| Measurement | Median ms |
| --- | ---: |
| Document ready | 492.9 |
| Machine lock granted | 813.1 |
| Streaming compile | 593.6 |
| Worker start | 504.3 |
| Open | 182.6 |
| Load RAM | 288.7 |
| Read frames | 10.7 |
| Unpack frames | 95.9 |
| Paint the saved marker | 2356.7 |
| Answer from the restored shell | 2500.5 |

The separate two-second shell target remains open on clean main.

## Windows park qualification

On Windows with Edge 159.0.4402.55, the e1c726a9 tree passed the full
park case in 74 s. The strict eight-second kill test parked and recovered
all 20 visits. The slowest park took 4107 ms. The restored shell answered
in 614 to 682 ms, median 656.5 ms. There were zero dialogs. The job
returned EXIT 0. [Windows park run](https://github.com/PodUtils/bunix/actions/runs/51635000272)

On clean main at 2f9e42bc, the two planner tests failed against the
6de1560 source and passed against the joined source. The full command
bash /kit/test.sh types mem app returned EXIT 0 with 205 memory tests.
The clean clone at e1c726a9 passed git fsck --full and git diff --check.

In the separate Windows trial on the same tree, an untouched tab closed
after the first replacement disk seal. The guest cold-booted, kept the
synced file and lost the tmpfs marker. The browser showed no dialog.
The close test returned EXIT 1. The R7 recovery goal remains open.
[Windows close run](https://github.com/PodUtils/bunix/actions/runs/51636398358)

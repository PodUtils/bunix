# First writes after a return or worker renewal

The candidate is `e17e25f`. It enables the same disk hold on every restored worker. The disk implementation and its crash-test results below carry forward from `c979f17`. On `e17e25f`, the five worker liveness tests passed again. All four worker reproductions still failed at their expected assertions. Browser observations collected on the earlier build are identified below. The renewal comparison uses a separate build of the immediate parent.

## Landing decision

**No.** A completed guest command lost its result in Chromium. Three worker schedules also show that a successful close can lose or roll back the running machine.

### A completed command lost its result

`app/test/review/hold-command.ts stream exec` ran the same shell command through two public worker requests. It wrote `accepted` to `/run/hold-command`, read it back and exited 0. On e17e25f the streamed `run` request took 118 ms. The page answered “saved” in 3 ms. Chromium was killed and the machine resumed, but the file was missing. Ordinary `exec` took 107 ms. That close took 884 ms and the file survived.

`app/src/run-lines.ts` starts the streamed program through `vm.session()`. Neither entry ends the hold. End the hold before spawning a user command in `runLines`. Cover other user operations that execute the configured guest helper. The ordinary `exec` handler currently exempts every invocation at the helper's path.

| Condition when the worker answers “saved” | Observation | Product change needed |
| --- | --- | --- |
| Two writable block devices match the save. Only the main device holds requests. | A write to the second device after the answer changes its generation. The next start rejects the memory with `snapshot-old`. The standard Debian page has one writable block device. The memory worker also supports `moreDisks`. | In `mem/src/vm.ts`, admit the fast close only when all writable devices can stay unchanged until `go-on`. Otherwise freeze the guest. |
| A quick save survives a process kill. The drive has not made the snapshot file names durable. | The next worker loads every saved byte and answers “saved”. A modeled power cut removes the snapshot. | In `mem/src/serve-vm.ts`, lock before proving the loaded save. Require proof for that same save before setting the answer to 1. Recheck the close identity after the proof. |
| Both names are durable. A new snapshot head reaches the host cache, then its flush fails. | A worker loads RAM byte 92 after a process kill and answers “saved”. A power cut restores byte 91. | The proof must also flush the loaded head. Checking names alone leaves this case open. |

With the previous close handler, the same three schedules attempted a freeze. The test kernel refused it and the worker reported failure in all three.

`app/test/review/hold-base.mjs` found a second writer on a *single* writable disk. It paused `MachineStorage.call("storage-save-over")` at the first write to the replacement file. The worker answered “saved”. Finishing the operation wrote the layer header directly to the top disk. Its snapshot identity changed and the guard returned `snapshot-other-disk`. Coordinate an in-flight base replacement with close before certifying the disk point. This operation is allowed for an OPFS base. The app refuses save-over on an external PC file.

Run `WORK=app/.work node --test mem/test/review/hold-disks.mjs` after building the SDK. The test uses the real worker message handler, VM startup, generation checks and snapshot files. A kernel double loads the RAM. It refuses a new freeze. A refusal therefore cannot pass for a successful save.

### Work observed after a return

A systemd service printed a counter to the guest console. No key, program request or sync came from the page after the return. The page received count 16 and reported “saved” in 99 ms. After a browser kill, a fresh kernel worker delivered count 11. This experiment listens to live worker messages, independently of the saved terminal text. See `app/test/review/hold-work.ts progress`.

The close lock also permits new program calls. In `hold-command.ts after`, the first close reported success. Ordinary `exec` then wrote and read its result in 105 ms. The page was still closing. A second close returned the cached success in 0 ms and the result was absent after resume. Queue mutating calls until `goOn`, or invalidate the close and capture the work before acknowledging it again.

The regression also occurs after renewal in an already-used page. With a 4.2 s close budget on each build, the immediate parent confirmed in 1,612 ms. Its last visible count was 12, next was 13, and the guest read 14 from `/run`. e17e25f confirmed in 16 ms. Its last visible count was also 12, but the next count was 4 and the guest read 5 from `/run`. Both machines resumed. This control rules out restored terminal text as the sole explanation.

A disk hold can keep an older checkpoint usable during a silent kill. A successful close that promises the current running machine must also account for RAM, guest output and other devices. For an observed workload, hold the guest at a current save before confirming the close.

## Worker renewals in e17e25f

Chromium 161 passed the full `e2e.ts leave` case on the set5 build in 443 seconds. All 24 closes resumed, including closes during changes of worker. The browser asked 19 times. After choosing to stay, the shell answered in 1,672 ms.

`mem/test/review/hold-start.mjs` sends `use` with a real pending write. The message after the boot reply released the disk. The message during `Vm.start` was lost and the disk was still holding the write after boot.

`app/test/review/renew-input.ts` checked nine real renewals with a read-only view of the disk hold. All four console keys reached the shell and released the hold. Keys arrived during suspension, at the starting event, after posting boot and at the running event. A standalone use at the running event also released it. Three other schedules left it on:

| User action | Messages sent to the new worker | Result |
| --- | --- | --- |
| Use during the starting event | `boot` | The page had no worker and then reset its use flag. |
| Use just after posting boot | `boot`, `use` | The worker received use during restore and forgot it. |
| The same early use, then another use at running | `boot`, `use` | The page suppressed the second signal. |

Reset use for the new worker before announcing startup. Remember use until that worker can consume it, then forward it once. A buffered console write already releases the hold independently.

### Repeated transactions

`renew-work.ts` restored a live Python process three times on a page that had already been used. In each new worker it committed a row with SQLite `synchronous=EXTRA`, appended four log records and called `fsync` after each record. A separate guest process started a one-second reply deadline when the transaction began. All three rows and all twelve records survived a browser kill in every run below.

| Set5 build and action | Guest transaction and log times (ms) | Total (ms) | Deadlines expired |
| --- | --- | ---: | ---: |
| Immediate parent, natural return | 25, 72, 109 | 206 | 0/3 |
| e17e25f, natural return | 3410, 2629, 2610 | 8649 | 3/3 |
| e17e25f, use on boot reply | 1004, 401, 586 | 1991 | 0/3 |

The durations start at the guest's live “begin” message in the replacement worker. They exclude the earlier freeze and worker creation. The totals describe these three transactions on a shared Linux host. A client can time out and then have its transaction commit. Scope the extension to a pending page close or use the active-job information to avoid imposing a new wait at every routine renewal.

## Release and workload results

`mem/test/review/hold-use.mjs` passed five worker cases. Sync and freeze released the write before entering the kernel, as did ordinary exec. A failed freeze reported `disk-full`. The worker remained live and a subsequent write and flush succeeded. The simulated guest helper issued a real held disk flush. Resume finished after 4,998 ms and stop after 5,002 ms. Both entered the kernel with the hold active and the worker timer released them. Exempting stop by executable path adds a full hold interval to this schedule.

In Chromium, a systemd job ran `apt-mark manual`, `apt-mark auto` and a filesystem sync over four e17e25f renewals. Each job ran in the new worker and checked package state. Natural release took 10,611 and 8,512 ms. Immediate use took 8,764 and 14,716 ms. All four passed. The overlap and small sample do not establish an apt slowdown.

Four returned SQLite WAL/FULL transactions took 3,199 and 3,308 ms on natural release and 8 and 16 ms on immediate use. After killing the browser, the disk boot contained all four acknowledged rows and passed `integrity_check`.

`hold-save-failure.mjs` failed three real snapshot-file operations after the hold drained: a frame write, a payload flush and a slot flush. Each failed close refused success. The guest continued, wrote a second block, saved again, then lost power. All three recoveries loaded the new memory and both blocks with matching disk metadata.

## Disk results

- `disk/test/review/hold-history.test.ts` passed 456 cuts and kills at host calls across 12 histories. Each case recovered twice. The oracle checked every sector, the flush boundary and the disk generation.
- `disk/test/review/hold-boundary.test.ts` passed two orders of kill and power cut across repeated returns. It also checked submission order and delayed a backend flush reply. Both the guest flush and its notification waited.
- `node disk/test/review/plant-hold.mjs` detected three separate changes by assertion. One admitted a held write, one answered a held flush, and one reversed dispatch.
- `hold-errors.test.ts` injected 20 drive errors before and after host writes and flushes. Later guest writes and flushes reported the first fatal error. Recovery kept each earlier acknowledged flush.
- `hold-full.test.ts` filled the modeled host during a 4 MiB write. A separate block remained readable. One case cut power during the stall. The other restored space and checked the entire write after a flush and a cut.
- `hold-layer.test.ts` disconnected a packed base file, then released a partial write, partial zero, discard, full-block zero and flush. The partial write waited for the same file. After reattachment, a second flush and a cut, every block matched and the base file and index were unchanged.
- `hold-sdk.mjs` checked the actual wasm submission and reap imports. A held flush gave no completed request or interrupt. The guest later received status 0 on backend success and `-EIO` on backend failure. An overlapping read returned the old block. A read after write completion returned the new block.
- The *host* flush counter has a separate error. `hold-flush-mark.mjs` submitted a flush, took `flushSeq`, and waited for a later flush. On the direct path the mark was 1 and the waiter stayed pending. On the held path the mark was 0 and releasing the first flush satisfied it. Allocate the sequence in `SegDevice.flush()` at submission and pass it through the hold. Complete it only after the backend succeeds. The set5 kernel imports `wasm_sync_begin` and `wasm_sync_end`; its ordinary sync also releases the hold first. The guest fsync tests did not show a false success.
- An aligned or partial write followed by an acknowledged flush issued after write completion survived the modeled cut. An overlapping flush missed a pending partial write on both the direct and held paths. In Chromium, Python overwrote 4,096 bytes and a separate 512-byte sector of an existing file, then called `fsync`. All 8,192 bytes matched after a browser kill, including the surrounding unchanged bytes. The held run took 3,941 ms and the immediate-use run took 492 ms.

## Browser coverage

Windows Edge 159.0.4402.55 on four CPUs and 16 GiB failed the stock `e2e.ts soon` case on the e17e25f tree. Twelve reload/tab visits resumed. The first browser kill cold-booted with `snapshot-old`. The next five cold-booted with `snapshot-none`. These six labels share a history: only the first establishes loss of the original shell. The “kill 0” followed the preceding iteration's 1,800 ms delay and the Windows process lookup. Its exact cutoff was not measured. [Windows run](https://github.com/PodUtils/bunix/actions/runs/51527427641)

Chromium 161 on Linux passed `app/test/e2e.ts soon` in 97 seconds. All 18 reported visits resumed. The shell variable survived and the background writer continued after input. The site used the set5 kernel and Debian image. The host limits individual files to 2 GiB. The page's initial 4 GB free-space probe killed the first browser with `SIGXFSZ`. The successful run returned a quota error for page truncate requests above 2 GiB. Guest writes, worker flushes and OPFS recovery ran normally.

The existing test sleeps after recording each return. Each delay therefore applies to the following close. The first close starts from sleep, and the last delay has no following close. `hold-ends.ts` placed the delays before each close on e17e25f. Chromium resumed 18/18 across six reloads, six tab closes and six browser kills. `early-kill.ts` started each trial from its own checkpoint and sampled the worker after PID lookup. Chromium resumed 7/7 kills at observed worker ages of 200–1,898 ms.

`app/test/review/hold-visit.ts` passed in 64 seconds. The second close rejected a key waiting on the page. After `goOn`, the shell received it. A key sent immediately before the next close survived a kill. Both shell variables survived a move to another tab on the following return. Handover took 7,605 ms, including save, release and load.

A hidden return still has an early-loss window. `hold-hidden.ts` hid a page with no input and no stats sample. At 693 ms its saved disk point was stale. A browser kill led to a cold boot with `snapshot-old`. The visible control still matched at 787 ms and resumed with its shell variable. `Saver.look()` treats a missing sample as a reason to sync. The worker's sync handler releases the hold. Keep explicit sync available. For a visibility-only sync with no input, have the worker check its untouched state before releasing.

On e17e25f, the native-file case passed on Chromium. It exported a real host file and opened it in place. Two returns, including a browser kill after a successful close, preserved the shell, a base-file marker and an overlay-only marker. Reading the entire native file again gave the original hash.

The ordinary-command control passed on Windows Edge. The command that started between two successful close calls finished in 73 ms and was missing after resume. Edge restored the streamed-command case in another tab; its first trial did not read the marker from that owner. [Windows run](https://github.com/PodUtils/bunix/actions/runs/51527444553)

A second Windows run checked the owner and reproduced the missing streamed result. The command exited 0, close returned true in 15 ms, and the resumed guest lacked the file. Seven independent kills using browser-reported PIDs all resumed at actual worker ages of 32–1,811 ms. The system PID lookup took 4,096 ms on its first call. Its nominal 1,800 ms trial actually killed at 5,904 ms, after a freeze and thaw and with `saved=false`; that trial cold-booted. Its other six trials resumed. This explains how the cutoff can move past the protected interval. It does not identify the precise moment of the earlier uninstrumented kill. The command wrapper's final `exit` returned 2 because each line had its own shell. These outcomes come from the individual test assertions. [Independent Windows trials](https://github.com/PodUtils/bunix/actions/runs/51529749829)

## Memory cost

`renew-input.ts pressure` measured actual requests on set5. One direct-writing guest thread and a second trial with 32 threads each produced one held 4,096-byte request with one view. Neither trial crossed 2 MiB in the held queue. Both completed their 128 KiB writes and file checks. The observed pending request and byte counts returned to zero. These two workloads do not bound other guests.

On Node 24.24.0, 512 held 4 KiB requests referred to 2 MiB of a preallocated wasm memory. After GC, their JS heap cost was 314,960 bytes. With the close lock held, 4,096 requests referred to 16 MiB and added 2,421,384 heap bytes. Both trials added zero ArrayBuffer bytes and delivered the original backing buffer to the disk. These are synthetic queue sizes. The measurement does not establish the maximum queue depth of Linux.

# First writes after a return

## Landing decision

**No.** A completed guest command lost its result in Chromium. Three worker schedules also show that a successful close can lose or roll back the running machine.

### A completed command lost its result

`app/test/review/hold-command.ts stream exec` ran the same shell command through two public worker requests. It wrote `accepted` to `/run/hold-command`, read it back and exited 0. The streamed `run` request took 102 ms. The page answered “saved” in 6 ms. Chromium was killed and the machine resumed, but the file was missing. Ordinary `exec` took 112 ms. That close took 791 ms and the file survived.

`app/src/run-lines.ts` starts the streamed program through `vm.session()`. Neither entry ends the hold. End the hold before spawning a user command in `runLines`. Cover other user operations that execute the configured guest helper. The ordinary `exec` handler currently exempts every invocation at the helper's path.

| Condition when the worker answers “saved” | Observation | Product change needed |
| --- | --- | --- |
| Two writable block devices match the save. Only the main device holds requests. | A write to the second device after the answer changes its generation. The next start rejects the memory with `snapshot-old`. The standard Debian page has one writable block device. The memory worker also supports `moreDisks`. | In `mem/src/vm.ts`, admit the fast close only when all writable devices can stay unchanged until `go-on`. Otherwise freeze the guest. |
| A quick save survives a process kill. The drive has not made the snapshot file names durable. | The next worker loads every saved byte and answers “saved”. A modeled power cut removes the snapshot. | In `mem/src/serve-vm.ts`, lock before proving the loaded save. Require proof for that same save before setting the answer to 1. Recheck the close identity after the proof. |
| Both names are durable. A new snapshot head reaches the host cache, then its flush fails. | A worker loads RAM byte 92 after a process kill and answers “saved”. A power cut restores byte 91. | The proof must also flush the loaded head. Checking names alone leaves this case open. |

With the previous close handler, the same three schedules attempted a freeze. The test kernel refused it and the worker reported failure in all three.

Run `WORK=app/.work node --test mem/test/review/hold-disks.mjs` after building the SDK. The test uses the real worker message handler, VM startup, generation checks and snapshot files. A kernel double loads the RAM. It refuses a new freeze. A refusal therefore cannot pass for a successful save.

## Disk results

- `disk/test/review/hold-history.test.ts` passed 456 cuts and kills at host calls across 12 histories. Each case recovered twice. The oracle checked every sector, the flush boundary and the disk generation.
- `disk/test/review/hold-boundary.test.ts` passed two orders of kill and power cut across repeated returns. It also checked submission order and delayed a backend flush reply. Both the guest flush and its notification waited.
- `node disk/test/review/plant-hold.mjs` detected three separate changes by assertion. One admitted a held write, one answered a held flush, and one reversed dispatch.
- `hold-errors.test.ts` injected 20 drive errors before and after host writes and flushes. Later guest writes and flushes reported the first fatal error. Recovery kept each earlier acknowledged flush.
- `hold-full.test.ts` filled the modeled host during a 4 MiB write. A separate block remained readable. One case cut power during the stall. The other restored space and checked the entire write after a flush and a cut.
- `hold-layer.test.ts` disconnected a packed base file, then released a partial write, partial zero, discard, full-block zero and flush. The partial write waited for the same file. After reattachment, a second flush and a cut, every block matched and the base file and index were unchanged.
- A read submitted while a write is pending can see the previous bytes. The SDK pins the request pages and reports the write as pending. An aligned or partial write followed by an acknowledged flush *issued after write completion* survived the modeled cut. An overlapping flush missed a pending partial write on both the direct and held paths.

## Browser coverage

Chromium 161 on Linux passed `app/test/e2e.ts soon` in 97 seconds. All 18 reported visits resumed. The shell variable survived and the background writer continued after input. The site used the set5 kernel and Debian image. The host limits individual files to 2 GiB. The page's initial 4 GB free-space probe killed the first browser with `SIGXFSZ`. The successful run returned a quota error for page truncate requests above 2 GiB. Guest writes, worker flushes and OPFS recovery ran normally.

The existing test sleeps after recording each return. Each delay therefore applies to the following close. The first close starts from sleep, and the last delay has no following close. Its result does not establish all 18 labeled combinations of delay and close method.

`app/test/review/hold-visit.ts` passed in 64 seconds. The second close rejected a key waiting on the page. After `goOn`, the shell received it. A key sent immediately before the next close survived a kill. Both shell variables survived a move to another tab on the following return. Handover took 7,605 ms, including save, release and load.

## Memory cost

On Node 24.24.0, 512 held 4 KiB requests referred to 2 MiB of a preallocated wasm memory. After GC, their JS heap cost was 314,960 bytes. With the close lock held, 4,096 requests referred to 16 MiB and added 2,421,384 heap bytes. Both trials added zero ArrayBuffer bytes and delivered the original backing buffer to the disk. These are synthetic queue sizes. The measurement does not establish the maximum queue depth of Linux.

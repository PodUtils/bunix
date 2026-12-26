# Memory of the web machine

These modules make a Linux machine in a browser tab use RAM only when the guest
needs it, and give the RAM back later. They wrap the public options of the
unkernel SDK. One small patch of the SDK is in `../sdk/patches/`.

| File | What it does |
| --- | --- |
| `src/image.ts`, `src/chunkstore.ts` | The root image from HTTP, kept on disk and not in RAM. |
| `src/ramcache.ts` | A small RAM cache that shrinks to nothing when it is idle. |
| `src/prefetch.ts` | Fetches the rest of the image in the background. |
| `src/snapfile.ts`, `src/snaphead.ts`, `src/snapframes.ts`, `src/codec.zig` | The file of a stopped machine: two files, whole saves and saves of the changes, LZ4 frames with checksums, and a hash of all pages that is made from the memory of the guest. |
| `src/guard.ts` | The rule that ties a snapshot to its disks. `snapshotMatches()` decides. |
| `src/vm.ts`, `src/vm-worker.ts` | One kernel in one worker: start, freeze, thaw, release. |
| `src/machine.ts` | The page's side: states, `compact()`, `suspend()`, `stats()`, events. |
| `src/policy.ts` | When a compaction is worth its cost. |
| `src/netlink.ts`, `src/net-worker.ts` | The network's host side in a worker that stays. |
| `src/agent.ts` | Reads `/proc/meminfo` in the guest without starting programs. |

## Use

```ts
const m = await Machine.open({
	kernelId: "<hash of unkernel.wasm>", dir: "main",
	image: { url: "/images/root.erofs" }, data: { name: "data", sizeMiB: 4096 },
	boot: { memoryMiB: 384, codeCacheMiB: 9 },
});
m.addEventListener("stats", (e) => show(e.detail));
```

`kernelId` must change with each build of the kernel.

## States

`running` -> `park()` -> `parked`: the guest is saved and stands still in RAM
until something needs it (input, an order of the page, a frame from the
network). It is the usual state of a machine that nobody uses, and its save
stays good for its disk. `src/plan.ts` says when to do this.

The page gives an automatic park the frame count from its idle sample.
After the host pauses delivery, the worker compares the count again.
A change cancels the park and resumes the link. A running checkpoint,
an explicit suspend and a worker replacement do not need a quiet link.

`running` -> `freeze()` -> `frozen` -> `thaw` (by `resume()`) or `release()` ->
`suspended` -> `resume()`. In `frozen` and `suspended` no guest code runs, so
the snapshot on disk stays equal to the disks. After the first disk write of a
guest that runs on, the snapshot does not match and is not used.

A page that closes can wait for a save with `saveNow(ms)`. A true result
means the guest stands still, the worker has checked the saved memory, and
both the selected head and its file name are durable. The deadline bounds
the wait on the page. A false result gives no assurance about this save.
`written` is weaker: the save is in its file, and nobody has read it back.
It stays after a closed tab. After a power cut within about a second, or with
wrong bytes on the drive, the next visit starts from the disk.
If the page stays open, `goOn()` ends the close hold as soon as its freeze
finishes. Storage checks can finish later. A compaction that has released
the old worker waits for the close hold before it starts the next worker.

A resume in the same tab keeps the host network queue. A new tab opens a
new link. A UDP reply held by the old tab can be lost when that tab closes.

## What stops a compaction

`compact()` and `freeze()` reject, and the guest runs on, when:

* a program is stopped (Ctrl-Z, SIGSTOP) or a debugger holds it. The kernel
  cannot park such a task. `src/agent.ts` finds it first, in 1 ms, because the
  kernel's own attempt holds the guest for 2 s;
* a task waits in the kernel for longer than 2 s;
* the page asks for the machine during the save (`resume()`).

Programs that the page started with `exec()` lose their pipes when the worker
is replaced, so the policy waits for their end. The console, its shells and
the guest's TCP connections go on.

## What a disk must do

The interface is `GuardedDisk` in `src/guard.ts`:

1. The disk has a generation number on stable storage. The first write or
   discard after an open or a seal makes it larger, and the new number is
   durable before the write reaches a file.
2. `snapshotSeal()` gives the number and settles when all contents are durable.
3. `snapshotState()` gives the same identity and number after a new open.

A swap device on a disk follows the same rule, because its contents are part of
the machine's memory.

## Build and test

```sh
export UNKERNEL_SRC=... UNKERNEL_WASM=... NODE_PATH_DIR=... OUT=...
sh build.sh
node --test test/*.test.ts                       # models, no browser
export CHROME=... PLAYWRIGHT=... WORK=... IMG=...
node test/smoke.ts                               # one compaction
node test/net.ts                                 # a connection over compactions
node test/kill.ts 100                            # random kills
node test/auto.ts                                # the policy, sleep and wake
node test/offline.ts                             # the image's server is down
BALLAST=130 node test/stress.ts 9 '&zram=1'      # fork, stop, aged memory, swap
node bench/memory.ts ours 'index.html?mem=512'   # the memory table
```

`WORK` must be on a real disk: Chromium keeps an incognito profile's files in
RAM, and a `tmpfs` counts as RAM too.

## Recovery of memory with its disks (R7 design)

One recovery point contains RAM, device state and an ordered list of disk
points. Each writable disk point names the disk identity, size, generation
and immutable block map. The image keeps its checked identity. The last
part ID in the memory head identifies the pair. The head sequence orders
publications. Signing a head does not change the pair ID.

Two designs can keep an older disk. A redo list in the memory file can
cover the small writes held during return. Before use, the reader must
apply that list exactly once by checking its start and end generations.
The current two MiB hold ends under load. A list taken at freeze also
cannot undo writes made earlier in the session. Use durable disk points
for the general case. A point holds the sealed block map and all segments
it needs. The current export moment keeps references in process memory.
A recovery point needs those references on disk before collection can run.

1. Hold the machine and its exclusive disk locks. Drain pending requests.
   Seal every writable disk, including additional drives. Persist and
   verify each point, its segment references and its directory names.
2. Write the new RAM frames and metadata to unused space. Check both,
   including delta dependencies. Keep every object needed by the previous
   complete pair. A failure to allocate space leaves that pair available.
   A signed head proves the name of its own file. A recreated alternate
   file needs a new directory sync before its head can replace the fallback.
3. Flush the alternate memory head. This is the single publication step
   for the entire list. A torn head fails its checksum. Never publish a
   current pointer on each drive in turn. A reader must validate the
   complete list before it opens any member for writes.
4. After a restart, take the same locks. Inspect both head slots in both
   files. Check the RAM and disk points for a candidate before resuming.
   Start a writable branch from the chosen maps. A kill during this step
   must allow the same selection on retry. Collect orphan stages only
   after checking every retained head. Refuse collection on a read error.
   A second tab or a replacement worker must acquire the locks first.

Guest flush completion promises durable disk contents. Keep the newest
live disk branch independently of the pair. Record possible completion
durably before acknowledging it. A crash before delivery can therefore
give a conservative cold start. A seal used by the snapshot writer must
not count as a guest flush. Treat ordinary completed writes as protected
too unless the device contract and user-visible recovery policy explicitly
permit their loss. If the live disks contain a protected newer write, boot
those disks together and explain that the open programs could not resume.
Keep the old pair for explicit recovery. Never mix its RAM with newer
blocks. A missing disk or an unreadable marker prevents automatic rollback.

An editor save or database commit survives on the live disks. If apt
flushed its journal mid-upgrade, Linux recovers that journal on boot.
A server response can already have reached another machine even without
a disk write. Restoring RAM cannot retract it. Exactly-once external work
needs a durable application transaction or a peer that rejects duplicates.

A kill while staging a save with no later protected effects should always
resume a complete pair. Count this case separately from the required cold
start after a newer confirmed write. Zero cold starts in both groups would
require delaying acknowledgement until the matching RAM is durable, or
recording enough guest execution to replay it. Neither guarantee follows
from retaining old blocks alone.

Measure retained segment and map bytes, peak staging space, flush latency,
save time and reopen time on the clean host. Include full storage, two
writable disks, two tabs and worker renewal. All costs are unmeasured.

The memory reader accepts an optional opaque `point` on a sealed disk
state. The SDK waits for every seal before the RAM writer runs. A save
with a point checks its new RAM frames before publishing the head.
At page close it can still append a delta when earlier changes reach
half the size of the full save. It defers file cleanup. The limit of
24 deltas or one full save of earlier changes still applies. A normal
save uses the lower limit again.
`openSnapshotPoint` prepares a private disk view under the open disk
lock. A disk with a protected newer write refuses. The reader verifies
the RAM before it selects any view and checks all disk states again before
starting Linux. The disk backend must persist the map and its blocks
across restart for this interface to provide recovery.

If the newest save has a different disk, generation, kernel, device ABI,
memory size or CPU count, the reader tries the retained heads in sequence
order. A head that matches all live disks needs no stored disk map. It checks each candidate
against all live disks, including the rule for protected writes.
It loads RAM from the head whose disk views passed. If every candidate
is refused, the newest head stays selected and the live disks stay open.
A storage read error stops startup. A read that returns zero before the
end of a complete slot, metadata block or frame is a storage error.
Keep the file intact. Retry when the storage works again.

On a built test site, run `node mem/test/read-retry.ts`. The test
worker stops a frame read during restore. The page must report a
drive error. A new tab must resume with the file and tmpfs markers.

If a valid pair requires a different
CPU count and no compatible pair can start, startup refuses the change.
The refusal leaves the live disk and its retained views intact.

Run each release check on the built site with a fresh browser profile.

| Command | Required result |
| --- | --- |
| `node app/test/again.ts kill --rounds 20 --quiet 8 --require-park --timings` | Keep the first visit in the series. All 20 guests must park and restore the shell variable, file and terminal marker. |
| `node mem/test/return-close.ts reload sealed` | Interrupt the first replacement save after the disk seal. The untouched guest must resume with both markers and zero dialogs. |
| `node mem/test/return-close.ts reload published` | Reload after RAM publication. Both markers must return with zero dialogs. |
| `node mem/test/return-close.ts reload sealed 1 --confirmed-write` | Keep the newer synced file. If the guest resumes, its tmpfs marker must have the newer value too. |

An untouched return can have a disk request that Linux still waits for.
On page close, keep that request held while the worker tries to save.
If it cannot freeze, verify the previous pair and report the older save.
The new programs or changes in RAM are outside that save. If the user
stays, release the request. A fast startup gives no guarantee that the
next RAM save will finish. A write already acknowledged to Linux still
requires the live disk. Check the held request in a real browser with
`node mem/test/return-close.ts kill pending 1 --activated-close`.

For the changed-disk release check, run the sealed and published cases
with `1 --changed-disk`. Each case reads the retained and live blocks
while the guest stands still. It requires a different byte on a writable
disk. An unchanged disk still exercises the ordinary interruption test.

Add `--trace-wake` to the local-site kill test with `--timings` to name
the worker message, interrupt mask, automatic wake reason and first
later disk operation. Compare their epoch times with `quietAt`, the
start of the host kill timer. A write from the test before that timer
is the positive control. No guest command runs during the interval.
Repeat at 18 quiet seconds to include a possible wake at 15 seconds.
Run the uninstrumented release check separately.

Record a separate result for each command. The sealed check currently
reproduces a loss of tmpfs on the set5 guest.

To inspect writes on an untouched return, run
`PAIR_TRACE=1 node mem/test/return-close.ts reload sealed` on a built
test site. The trace counts guest write, zero, discard and flush requests
before the worker reports running, in the next 200 ms, and after that
until the first seal. It gives the offsets and sizes of the first 24.
A held request may complete much later. The resume flag shows time
overlap with the guest command. It cannot identify the issuing process.
The trace counts resume and checkpoint commands. It splits completed
flushes at the first VM freeze call and the first kernel snapshot request.
The last group includes retries. Add `PAIR_BLOCKS=1` to compare the
first changed flat disk with its retained map while the guest is frozen.
The trace reports a byte offset for a difference. It treats holes as
zeroes. It does not sample a layered disk or a disk without a retained map.

To identify tasks with writes after resume, run
`node mem/test/return-writers.ts`. The disposable guest starts its
observer before suspend. After resume, the page reads the observer's new
console samples. It sends no guest command in that interval. Linux
accounts bytes against task names. The counters include writeback
and do not identify the task that changed a specific disk block.
The diagnostic disables automatic saves and adds a guest process.

For the set5 guest with an ext4 data disk, use
`PAIR_EXT4=1 node mem/test/return-close.ts kill pending 2`.
This also enables the trace. Before sleep, read the block size and
the inode table locations with dumpe2fs. For each recorded zero request,
`inodeTableGroup` gives the group whose table starts at this offset.
A null value means that no table starts there. An offset alone cannot
show that a write is safe to discard.

Run `node mem/test/return-close.ts reload flushed` to stop after the
first flush of a changed disk on an untouched return. The disk has
completed the flush. The block driver still waits for the reply. Require
a higher generation, no freeze request and no snapshot request. Check
both files on return. A failure here precedes the disk seal of the
replacement save. If the automatic save started first, the test reports
the recovery result and fails the order check. Repeat with
`node mem/test/return-close.ts reload flushed 1 --auto-off` to isolate
the first changed flush without an automatic save on the returned tab.
Keep the automatic case as a separate check.

Run `node mem/test/return-close.ts kill pending 2` to interrupt the
return while a disk request waits. The worker must still report that
the old save matches. The trace must show no completed flush. The next
visit must resume both the file and the value in tmpfs. This check
covers the wait before a seal. Run the sealed case separately.

An interrupted save can follow a confirmed write. To check this case, run
`node mem/test/return-close.ts kill sealed 1 --confirmed-write`.
The first pair contains one value in a file and in tmpfs. After resume,
the guest writes a different value to both and completes sync. The test
kills the browser before the next RAM publication. The disk must contain
the second value. If Linux resumes, tmpfs must contain it too. A cold
boot must report the disk generation change. Repeat with `published`
in place of `sealed`. Both second values must then resume.

Run `node mem/test/return-close.ts reload sealed 1 --retained-copy`
to check the older pair independently. This test uses one flat data disk
and a read-only image. It confirms a newer file before interrupting the
save. A separate guest loads the earlier RAM and a copy of its retained
disk map. It checks the earlier file and tmpfs, then changes its private
disk. Opening the live disk again must return the newer confirmed file.
The ordinary sealed reload test still requires automatic resume.

Before an adapter retires disk points, the RAM writer settles the file
names and both files under the save lock. It reads both slots of each
file and checks the metadata of each nonempty slot. Every point in those
slots stays. A damaged or unknown slot, a failed flush or an uncertain
name leaves the points in place. A disk must also keep active views.

### Seglog points

After the SDK seals the disks, the VM scans both RAM files for map
references. This includes the case of a first save that did not finish.
Each seglog device copies its map into the disk checkpoint. A layer
uses the map of its top disk, including the base header and change bits.
The point string names the local disk and its write generation.
Checkpoint feature 8 adds a count at word 21 and three words per map
(generation low, generation high, number of references). The references
follow the live map in the checked stream. Four RAM slots can keep four
maps. One more can be in preparation. A failed scan keeps all maps.
If no slot remains, the save fails before it writes RAM.

Before a full save reuses a nonempty file from the start, verify the
current image and settle its file. Truncate the target and flush the
change before writing the new body. Otherwise the second slot can still
name metadata that the new body overwrote. This stops map collection
even after a successful save. Never truncate the file of the selected
image or the newest publication during staging.

The disk writes the segment table and maps to the alternate checkpoint.
It flushes them and compares each entry with the writer. Only then does
it write the new header. It flushes the header and reads it back before
it returns a point. A restart selects the newest valid header. A restart loads the maps before collection. The collector
skips all their segments. Once no RAM slot names a map, the next scan
can drop it. The usual two checkpoints must retire a dead segment before
the disk can reuse it. Exports read the live map only.

A different generation can contain the same blocks. Before starting the
guest, compare the cluster numbers, masks and bytes. Check clusters
with changed references first. Read each shared cluster once before
accepting a match. If the live cluster passes and the older copy has
a bad checksum, reject that save. A bad live record or a read error
stops the check. Use two cluster buffers and one list of references
instead of a second copy of the live map. Only an exact match
allows the open handle to report the saved generation. The disk on the
drive stays unchanged. For a pack, compare the bytes that each map takes from the base or the
writable layer. A copied base block can still match. The comparison
requires the same base header. A different block on any drive requires the live
disks and a cold boot. This protects confirmed writes. It also means
that a guest that writes during the resume hook can still lose its open
programs on a second interruption. The page has no explicit way to open
the older maps as a separate machine yet.

## Eight hours of browser use

Use a built site, Chromium on Linux and a fresh profile for each part.
Set OUT, TEST_WORK, CHROME and NODE_PATH_DIR as for app/test/again.ts.
Run these four commands in separate main test slots.

    node mem/test/robot.ts steady
    node mem/test/robot.ts tab
    node mem/test/robot.ts kill
    node mem/test/robot.ts mixed

Each part runs for at least two hours after login. The steady part keeps
the same tab. The tab part closes it after a reply. The kill part ends
the browser eight seconds after a reply. The mixed part alternates the
two interruptions. The profile stays on disk for the whole part.
A second argument sets the duration in seconds for short checks.

The user types an edit in the guest. Python compiles a page builder and
runs the bytecode. A second Chromium tab follows a link to the result
on a local preview server. The user appends another line before leaving.
Check all lines against a copy outside the browser. Also check the source,
the built page, a file in shared memory, terminal text and a live shell
variable. Each return must resume. A cold boot fails the check.
For a tab close, the log gives the wait limit and elapsed milliseconds
for each save call that the browser reports. An incomplete call can
finish during the next wait. The file and shell checks decide recovery.

At the first parked check after one hour and at the end, sum RssAnon
for the browser and its children. Use the median of five sums taken
250 ms apart. In the mixed part use the return after a kill for both
samples. Require the last median to be at most 1.1 times the first in
each part. A short check uses the midpoint up to one hour. It gives
no endurance result. Only main results count.

While input waits for a save, the page checks the guest every half
second. If an idle guest can park, save the input and park it before
automatic renewal. A new worker could write to the disk and invalidate
that save. A later wake with no new input can renew the worker. Repeated
typing can delay memory release. The user can still request renewal.

### Interruptions across both disk checkpoints and RAM

Build the memory codec. Run the two cases with this command.

```sh
PAIR_CUTS=200 node --test --test-name-pattern="interrupt both" mem/test/seg-pair.test.ts
```

The test uses two SegDevice disks and the RAM writer on model files.
It interrupts writes, truncations and flushes from the seal through
publication. Each column cycles through the operations in order.
One column writes the same block without a guest flush. The other
writes a different block and waits for the flush before the save.
Check both disks and each loaded RAM page after each restart.
Repeat each operation with power loss and with a full drive.
A model restart cannot test browser shutdown or Linux background writes.

### Copy of a pair after a confirmed write

A cold start on newer disks can leave a complete older pair. To recover
its programs in a separate machine, keep the source machine closed and
lock all disks and the RAM files. Verify the selected RAM head. For each
writable seglog drive, use `copyPoint(source, saved, target, machine)`
from `disk/src/copy-point.ts` in the `make` callback of `openDisk`.
Use a new machine ID and empty destinations. Require a fresh disk for
each call. For a layer, copy the top and supply the original base when
opening the copy. An imported disk can still have its parent's identity
and generation. Its private map then has generation zero.

Reopen all copies. Check them against the same RAM head before making
the new machine visible. Abort if any map, base or RAM is missing or
damaged, or if a disk is full. No step replaces a live disk. The copy
can need space for all the old data. Only use it on request. The page
does not yet offer this operation.

The two-drive cut test above also opens copies after each refusal due
to a confirmed change. It checks the old bytes and loads the matching
RAM, then checks the confirmed bytes on the live disk again.

### Kill during maintenance after a wake

Run `node mem/test/maintenance-gap.ts kills`. Start the guest maintenance
service after a park. Start the delay when the page observes the wake.
Kill the browser after 1, 2, 3 and 5 seconds in turn. Repeat ten times.
Each visit must read its own shell answer and all previous synced files.
Use `EACH=1` for one pass over the four delays. This test does not wait
for the service to finish before it starts the delay.

### Kill after a wake and a confirmed file change

On a built site, run `node mem/test/wake-gap.ts`. Each case uses a new
browser profile. It writes a marker in tmpfs, writes a file, and waits
for the guest to park. A guest command wakes it, waits half a second,
changes the file and completes sync. The host kills the browser 1, 2, 3
or 5 seconds after the command returns. No guest request runs during
that wait. The test checks the changed file, the earlier tmpfs marker
and the startup result. Each delay must recover all three. An argument
such as `2` runs one delay. The times are test deadlines.

Use `node mem/test/flush-point.ts` on a built site with the patched SDK
in the build directory to probe the guest flush boundary. The test worker
holds the answer to one durable flush. It requests a snapshot while that
answer is pending. It reports the kernel result, outstanding request
count and whether the RAM commit callback ran. It releases the answer
after the result or eight seconds. It then reads the confirmed file and
saves again. An exit of zero means the probe completed. The printed result
says whether the pending flush could be captured.

Run `node mem/test/flush-point.ts return` for the first flush that
observes a changed disk after the VM starts from a save. The test
disables automatic saves. It sends no guest command after the return
until the probe reports its result. It checks that the new document
had no user activation. A task named in the refusal waited at the
snapshot boundary. The name alone does not identify the writer.

For a byte-level check of a cold start, run
`node mem/test/return-close.ts reload sealed 1 --flushed-byte`.
On an untouched return this probe records a flush when the guest block driver
receives a successful reply, either at submission or when it reaps
the request. It excludes a flush that
started with a change in flight. At the seal, it compares flat disks
with their retained maps. It requires a differing byte that no write,
discard or zero request touched between flush submission and the seal.
The log gives the disk and offset. The probe then reloads and checks
the file and tmpfs markers with the usual resume assertion. A witnessed
byte establishes which version the disk promised to Linux. The separate
confirmed-write case waits for a shell command to finish sync before
the cut. Repeat with published to interrupt after RAM publication.
On reopening, the test reads that offset before Linux runs. It compares
the live byte with both retained maps. Only the location and equality
results leave the test worker.

### First shell after a PC restart

Use a persistent test directory and the same static site for both runs.
Set OUT, NODE_PATH_DIR, CHROME and TEST_WORK as for the page tests. On
Windows set CHROME to Edge. Start with a new TEST_WORK for each trial.

    node mem/test/restart.ts prepare

This saves a value in the interactive shell, closes the browser and
records the OS boot time. After the next scheduled PC restart, run:

    node mem/test/restart.ts measure

The test uses the same profile, port and build. It checks the OS boot
time before opening the profile. It requires a reply with the saved
value from the resumed shell. It reports the elapsed time from page
navigation to observation of the reply. Terminal polling adds up to
one poll interval under normal scheduling. Browser launch has a separate
time. A reply at or after five seconds fails the gate. The first attempt
spends the trial. Specify a physical PC and record its configuration for
a row 11 result. A virtual machine can also report a new OS boot time.

For a same-boot control, run prepare and then replace measure with
control. Use a separate TEST_WORK for the physical restart.

### A save after recovery of another CPU profile

A disk can fit two heads. For example, the newest head B has four CPUs.
A start with two CPUs can select the earlier head A. Selection does not
publish A. A kill before the next publication must still let four CPUs
start B and two CPUs start A. Both heads can share a file.

Keep B when reclaiming space. If A and B share a file, place the next
full save in the other file. If they use different files, a delta on A
can leave B alone. When A needs a full save, stage it after B in its
file. Bit zero of the head features marks a full image that starts
after the usual data offset. A reader that lacks this feature treats
the slot as foreign. Check the new body and publish the other slot
in that file.
A failed allocation must leave both previous bodies intact. Normal
rotation can reclaim the extra space after publication. No disk map
changes when a different CPU profile starts.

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

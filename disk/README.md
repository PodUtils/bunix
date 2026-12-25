# disk/: a persistent disk in a browser

A block device for a guest system in a browser tab. The data is in the
origin private file system (OPFS) of the browser, or in a directory of plain
files. The disk knows only blocks: the file system is the work of the guest.
TypeScript without dependencies; the codec is a small wasm module with its C
source in this directory.

* The disk is thin. It takes space only for blocks with data, and it gives
  space back after a discard of the guest.
* The data is compressed (LZ4) and each record has a checksum (XXH32).
* Each flush that completed survives the end of the tab, of the browser and
  of the power.
* A full host never gives the guest an I/O error. The writes wait, and the
  page gets a report.
* The map needs 1.1 MiB of memory for each GiB of data (measured after a
  package install; 128 KiB at best, 3.1 MiB at worst). All caches have a limit.

## Use

With unkernel, the worker entry of the kernel adds the device kind:

```ts
import { seglogDisk } from "disk/src/unkernel.ts";
serveKernel(port, { devices: extendDevices(webDevices, { disks: { seglog: seglogDisk } }), ... });
```

The page then asks for the disk with a plain object, and it controls the
disk through a channel:

```ts
const machine = newId();                         // the page keeps this id
createKernel({ worker: true, disks: [{ kind: "seglog", machine, create: true, size: 64 * 2 ** 30 }] });

const disk = new DiskControl({ machine });
disk.onReport = (r) => { /* space: ok, low, stalled; error; progress of an export */ };
await disk.export(await showSaveFilePicker());   // while the guest runs
await disk.retry();                              // the user made space on the host
```

A disk belongs to a machine. The id of the machine and the name of the disk
(`main` if nothing else is given) are the directory, the lock and the name of
the channel, so one site can have many machines. `listMachines()` and
`removeMachine(id)` are in `src/place.ts`; a machine with an open disk is not
removed. The page gives `create: true` only for a new machine. An open never makes a disk without it. `openDisk()` has the
option `make` for the first content of a new disk.

A backup takes the place of a disk in two steps, in a worker of the page:

```ts
const ref = { machine }, home = await diskHome(ref, { create: true });
const { dir } = await stageImport(home, ref, file.stream());   // the machine can run
// stop the machine, then:
await switchDisk(home, ref, dir);
```

`stageImport()` writes a new disk beside the old one. A bad image or a host
without space for both is an error, and the old disk is as before.
`switchDisk()` is one durable write: a crash gives the old disk or the
complete new one. `checkImage(stream)` reads an image and writes nothing. It
has the same decoder as the import.

The name of an error says what the page can do:

| Error | Meaning |
|---|---|
| `NoDiskError`, `state: "absent"` | nothing was ever made here |
| `NoDiskError`, `state: "partial"` | a format, an import or a removal did not end; a new disk can take the place |
| `CorruptDiskError` | there is a disk, and it is damaged |
| `UnsupportedDiskError` | a newer program made it; nothing was written |
| `WrongMachineError` | the files belong to a different machine |
| `DiskExistsError` | `importDisk()` does not go over a complete disk |
| `QuotaExceededError` | only from an import or an export: the host has no space for it |
| `DiskInUseError` | a different tab or worker has it open |

The disks are in a storage bucket with the name `web-disk` (`src/place.ts`). A
page must call `persistDisks()`. Without it, the browser can remove the data
of the site when the host has little space.

| File | Contents |
|---|---|
| `src/disk.ts`, `src/options.ts` | `SegDisk`: open, format, read, write, discard, flush |
| `src/device.ts` | `SegDevice`: the `BlockDevice` of unkernel, and when to do the housekeeping |
| `src/unkernel.ts`, `src/control.ts` | the device kind, and the channel to the page |
| `src/home.ts` | open, make, replace and remove a disk |
| `src/image.ts`, `src/pack.ts` | export and import as a stream; the format of an image and its decoder |
| `src/slots.ts`, `src/super.ts`, `src/machine.ts` | the rules for versions; the superblock; ids and names |
| `src/backend.ts` | the interface of a host: eight calls for a file, six for a directory of files, four for the directory of a disk |
| `src/opfs.ts`, `src/node-files.ts` | the two hosts |
| `src/place.ts` | where the disks are: a storage bucket, or the root of the origin |
| `src/flush-worker.ts`, `src/flusher.ts` | a second thread that only flushes, for a slow medium |
| `src/log.ts`, `src/map.ts`, `src/read.ts`, `src/io.ts` | the log, the map, the readers, the requests |
| `src/ckpt.ts`, `src/recover.ts` | checkpoints and recovery |
| `src/segments.ts`, `src/collect.ts`, `src/keeper.ts` | the files, the collector, the housekeeping |
| `src/codec.ts` | the calls to the wasm module |
| `codec/` | LZ4 and XXH32 in C; `sh codec/build.sh` makes `src/codec-wasm.ts` |

## Format

A disk has a directory. In it are the file `current` and one directory with a
random name for each format or import. `current` has two slots like the
superblock. It says which directory is the disk, and its handle is the lock.
The other directories are an old disk or an import that did not end; the next
start removes them. The directory of the disk has these files:

| File | Contents |
|---|---|
| `super` | two slots of 4096 bytes: 64 fixed bytes, then JSON with the size, the segment size, the ids and the write generation |
| `ckpt-a`, `ckpt-b` | the newest two checkpoints |
| `reserve` | space for a full host (see below) |
| `seg-0000` ... | segments of up to 32 MiB with records; at most 8192 |

**Records.** The disk is divided into clusters of 64 KiB (16 blocks). A
record has the data of one cluster, or of a part of it, as one LZ4 block. It
starts at a multiple of 64 bytes and has a header of 32 bytes (`format.ts`):
checksum, type, epoch, sequence number, and a mask of the blocks. Blocks that
contain only zeros are not stored: a second mask says that they are empty.
The other types are TRIM (a range of blocks becomes empty), LINK (the next
segment of the log) and EPOCH (a new session).

**Versions.** The first 64 bytes of a slot, the first 7 words of a checkpoint
and the header of a record are the same in each version of the format
(`slots.ts`, `ckpt.ts`, `format.ts`). A program selects the newest slot
with a correct checksum, and only then reads its version. Two words have
features: `refuse` for those that a program must know, `ignore` for the
others. If a program finds a version, a feature in `refuse` or a correct
record that it does not know, it reports `UnsupportedDiskError`. It reads
all parts, also the complete log, before its first write. So it leaves no
trace on such a disk. Each change of a slot file is durable in both slots
before anything depends on it. A start first flushes the file, and then gives
both slots the newest content. The flush is necessary also if both slots are
the same: two sessions can have ended before their flush, one after the other.
A write never goes over the only slot that is good, also not in the next try
after an error between the two slots. So a power cut can tear it, and a slot
can be larger than a sector of the medium.
A program that changes the format must do the same: first both slots, then
the new content. This includes the header of a layer (`layer.ts`): a new
version of it needs a bit in `refuse` of the superblock. It also includes a
larger record and a larger location, because an old program takes a record
with a length that it does not know for the end of the log. The bits of
`refuse` in the superblock are 1 for a layer, and 2 for encrypted content,
which no program writes yet. An old program does not keep the bytes 36 to 63
of a slot, which are zeros now, so a use of them needs a bit too.

**Identity.** Each disk has an id of its own, also a copy. `uid` is a
different number: it is only the seed of the checksums. The write generation
grows with the first write after each seal (a machine snapshot, an export, a
start). The id and the generation together name one content. A copy records
the point that it came from as its `parent`. Until its first write, it still
is that content, so a machine snapshot of the parent starts on it. After the
write it has a point of its own, and two copies never have the same one. A
growth is also a new generation, and a machine snapshot also names the size.
A program that copies a disk and writes the copy must make it with a new id
and the old point as `parent`, as an import does. Only a move keeps the id.
If the files are copied without this program (a synchronized or a restored
browser profile), the two disks have the same id. For this, a generation is a
count with 26 random bits below it.

**Order.** Changes of the same block at the same time get the order in which
they came. A write of a part of a block reads the block first, so without this
order a different change of the same block would be lost.

**The log.** All records of the guest go to one segment, the head, until it
is full. Then a LINK record names the next one. A guest flush thus writes one
file and flushes one file, whatever blocks the guest changed. The head has
its full length from the start, and the empty end is cut off at a clean stop.

**Flushes.** On a fast medium, the thread of the kernel flushes. When flushes
take more than 2 ms, a worker with a second handle does it, and the guest
continues. The worker has a handle only while the length of the file does not
change: Chromium adds the growth of a file to the quota for each open handle.

**The map** says where the newest data of each cluster is. It is in memory
only: 8 bytes for each cluster, and 12 bytes for each record of a cluster
with more than one. A checkpoint is a compressed copy of it.

**The collector** copies the live data out of segments with much garbage. It
writes to its own segment, the cold head, which is not a part of the log. It
also joins clusters whose data is in many small records.

## Why a crash loses nothing

1. *A flush covers all writes that were complete before it.* A write that
   still runs has no promise, as on a real disk. The flush writes the buffer
   of the log to the head and flushes each file with new log data. Only then
   it completes.
2. *Recovery finds these writes.* It loads the newest correct checkpoint, and
   replays the log from the place that the checkpoint names. A record counts
   only if its checksum, its sequence number and its epoch are correct. The
   first record that is not correct is the end of the log. All flushed
   records are before it, because the log has no gaps. After a kill, the end
   of the log can be in the cache of the host only. So the disk flushes it
   before the guest reads: what a guest finds at its start stays.
3. *Old records never come back.* The content after the end of the log can be
   from a session that the crash made void. Each session has a random epoch,
   and its first record names the epoch before it. So a record of a void
   session never continues a different session. A counter would not be
   sufficient, because two sessions after the same crash would get the same
   number.
4. *One correct checkpoint is always there.* The two files are used in turn.
   Before the disk writes over the older one, it makes the newer one durable.
   It flushes the new body and compares its segment table and block references
   with the live tables. Only then does it write, flush and check the header.
   If the body check fails, recovery can replay the log from the other slot.
5. *A segment becomes empty only when nothing needs it.* Copies of the
   collector count only from the next checkpoint. The source is emptied when
   neither of the two checkpoints refers to it, and only after the newer one
   is durable. If a power cut took the newer one away, the checkpoint before
   the older one would come back in its file, and that one can still refer to
   the source.
6. *Files keep their names.* Chromium writes the names of OPFS files to a
   database without a sync, so a power cut can remove a file whose data is
   durable. The disk makes its files in advance, in groups, and makes their
   names durable before it writes to them (`opfs.ts`). It never removes or
   renames a file. A session can end between the two steps. So a start makes
   the names durable again if there are files that the checkpoint does not
   know. If a full host refuses that, the disk opens, and these files stay
   unused; a checkpoint says which ones they are (`ckpt.ts`).
7. *A disk is current only when it is complete.* A format and an import make
   all files, the content and the names durable. Then one write to `current`
   makes them the disk. The old directory goes only after the second slot is
   durable. After an error between the two slots, both directories stay, and
   the next start says which one is the disk. If the host then takes no write,
   the disk opens, and both directories stay until a later start. A start and
   a switch look at the superblock of the disk before they remove another
   directory, and for a layer also at its header. An import has a mark until
   a switch takes it, and only an import with this mark can be dropped.
8. *The directory keeps its owner.* Chromium also notes without a sync which
   directory belongs to a new origin. If a power cut loses this note, the next
   start of the browser deletes the directory with all of its files. The
   record of a storage bucket is durable before the bucket is open, so the
   disks are in a bucket (`place.ts`).

The disk promises more than a hard disk does: after a crash the content is
the one after some point in the order of the writes, and that point is not
before the last completed flush. A write of more than one cluster that no
flush covers can be there in part, from its start. A read and a write of the
same blocks at the same time have no order: each cluster is the old one or the
new one.

## Export and import

An export seals the disk and takes its map in one step. Then the guest
continues, and the collector empties no segment until the export ends. The
image has all writes that were complete at the seal, and no later one. For
the file system of the guest, this is the state after a power cut at that
time; its journal repairs it. The page gets the point of the image.

A `pack` has the clusters with data, compressed, and the size, the text and
the point of the disk. Its header follows the same rules for versions. A `raw`
image has all bytes and no names. An import always makes a new disk. The disk
is complete only after the last record was checked, so a damaged image gives
no disk.

## A full host

`reserve` takes space of two segments and the buffers of the log and the
collector (2.25 segments of the usual size), and of two checkpoints. When the
host is full, the guest can use one part of it, and the page gets the report
`low`. The rest is only for
the disk: it needs space to write the end of the log and a checkpoint before
it can give garbage back. If nothing more can be given back, the page gets
`stalled`, and the writes of the guest wait. The disk tries again each second,
and at once after `retry()`. Reads continue to work, and so do an export and
a machine snapshot: they get the space that is only for the disk.

A start needs no space. What it would write waits: the second slot, a larger
size, the files of empty segments, and the header of a layer after a save that
was stopped. The guest reads, and its writes wait as above.

On a full host the collector empties one segment at a time, and it copies the
records as they are. It does not join the parts of a cluster then, because a
joined cluster can be 16 times larger than the block that the segment had, and
the reserve is not enough for that. New writes wait until the collector has
finished, so that they do not take its space.

## Limits

* One tab at a time can open a disk (`DiskInUseError`).
* The largest disk has 8192 segments of 32 MiB: 256 GiB of compressed data.
* Chromium gives an origin at most 60% of the complete size of the medium. At
  this limit the host is full for the disk, also if the medium has free space.
  `navigator.storage.estimate()` does not show it: on a medium of 384 MiB, it
  gave a quota of 1149 MiB.
* A browser without storage buckets gets a disk in the root of the origin. In
  the first session of a new origin, a power cut can then remove the disk
  until the system has written its cache (up to 30 seconds on Linux).
* The browser must have `FileSystemSyncAccessHandle` (Chromium, in a
  dedicated worker). The second handle for flushes needs the mode
  `readwrite-unsafe`, and its worker starts from a `blob:` URL, which the
  content security policy of the page must permit. Without them, a flush
  always stops the thread of the disk.
* The log heads and the reserve take quota in addition to the data: after a
  package install and its removal, the browser counted 419 MiB for 252 MiB of
  stored data. On a file system with sparse files, most of the difference is
  not on the medium (the files took 255 MiB).
* An error of the medium that is not a full host stops all writes. The data
  that is already durable stays readable. If a host accepts a write and has no
  space at the flush, this is such an error: nobody knows then which bytes are
  on the medium. The next start has the content of the last completed flush, or
  a later one. The segments have their full length before the first write, so
  this needs a host that gives a length without space.
* The first start of a disk that the first program made (before 2026-12-23,
  12:00 UTC) makes all names durable. If the host is full and refuses that, the
  free files of the disk stay unused, so writes can wait although the first
  program would go on. It could lose flushed writes in the same place.
* The removal of a machine with more than one disk is one step for each disk.
  A stop between two steps leaves a machine without some of its disks. The next
  removal ends it.
* A raw image does not show if it is complete. The caller must say its length
  (`size`, or `raw` if the disk is larger).
* If the worker of the kernel is killed, nobody answers the page. The page must
  close its `DiskControl`; then all open questions get an error.
* If a checkpoint file is missing (only damage does that) and a full host
  takes no new name, the disk opens and works, but no checkpoint is written.
  So the collector cannot give space back until the host has space again.
* On a full host, a segment with less than 3% garbage stays as it is. So up to
  3% of the stored bytes can be garbage while the writes wait.
* A flush in the second thread uses a second handle of the same file. A local
  file system then flushes the writes of all handles, and it reports their
  errors. A network file system can report an error only to the handle that
  wrote.
* `removeMachine()` looks for the disks of a machine once. A tab must not make
  a new disk for this machine at the same time.
* Numbers have ends: 2^31 checkpoints (68 years with one in each second) and
  2^48 records.
* A restore needs space for the old disk and the new one at the same time.
* If both checkpoints are damaged, the disk does not open. There is no repair
  program.

## Tests

Node 24 runs the TypeScript files directly. The browser tests need
`CHROME=/path/to/chrome`, the comparisons need `UNKERNEL=/path/to/checkout`
(for its `OpfsDisk`), and the guest test also needs
`UNKERNEL_DIST=/path/to/package/dist`. The tests in `test/power` use sudo,
device-mapper and loop devices with names that start with `bunix-`. Each run
writes the commands that remove them to `undo.sh` in its directory.

| Command | What it does |
|---|---|
| `node --test test/*.test.ts` | unit tests, some seconds. `home.test.ts` stops a restore and a removal at each call, `stops.test.ts` stops two sessions one after the other, `order.test.ts` has work that overlaps |
| `node test/sim.ts --cases 3000` | the simulator: random work, with a kill or a power cut at a random call, also during recovery; then the same with small changes of one block at the same time (`small.ts`), and with up to 32 requests at the same time, exports and little space (`many.ts`). It also compares each read during the work |
| `SEEDS=1000 node --test test/copy.test.ts` | more exports during writes, compared block by block |
| `node test/versions.ts --old COMMIT` | the program of an older commit and this one open the same disk in turn, on hosts that also refuse new names: no sequence may be worse than to stay on the older one |
| `node test/plant.ts` | puts known faults into a copy of the sources; the tests must find each one. `test/plant-storage.ts` is the same for layers and saved files |
| `node test/sim-opfs-disk.ts --names real` | the same model with the `OpfsDisk` of unkernel; `--crash both` is a kill, a start and then a power cut |
| `node test/browser/checks.ts --small` | the OPFS back end: many files, quota, export, a full file system |
| `node test/browser/crash.ts --mode tab` or `browser` | kills the renderer or all of Chromium during a verified load |
| `node test/browser/guest.ts` | a Debian guest on the disk: kills, `e2fsck`, and a restart after a clean stop |
| `node test/power/cut.ts --host chrome` or `node` | records each write to the medium, then makes the medium as it was at a power cut and checks it |
| `node test/power/names.ts` | how long a new OPFS file needs until its name survives a power cut |
| `node bench/record-trace.ts OUT DIR` | records the block requests of a package install |
| `node bench/replay.ts TRACE --disk seglog,opfs` | runs the record against the two disks |
| `node bench/codec.ts FILES` | the speed of the codec |

`test/fixtures/v1.json` has the bytes of a disk of version 1, and of 30
variants: damage, and parts of a newer program. This file never changes. A
new version of the format gets a new file, and both must pass.

`test/model.ts` is the model of a host with a cache. At a power cut it keeps
any subset of the sectors that no flush covers, and any subset of the new
names that no `syncNames()` covers.

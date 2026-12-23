What must change before the first beta. After it, users have data, and paths,
names and formats cannot change without a migration. `docs/before-beta.md` has
the rules in short form.

# T-015: Disk: versions and feature flags that an old program cannot misread

**Source:** Review of the design (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P0
**Effort:** M
**Status:** partial

## Problem

An old version of the disk code drops the newest header when its version is
not known, and opens the older one. It can then write over a disk of a newer
version.

## Premise

* Read before the first version: `disk/src/format.ts`. The function that
  reads a header checks the version before it chooses the newest header.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: disk.

## Approach

Choose the newest header with a correct checksum, then read its version.
Give different results for: absent, half made, damaged, not supported. "Not
supported" never writes. Add two sets of flags: features that an old reader
can ignore, and features that it must refuse.

## Prove

```sh
node --test disk/test/*.test.ts
node disk/test/plant.ts
```

# T-016: Machines have an id, and one origin can hold several

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

The disk, the lock, the saved screen, the settings and the export use one
fixed name. A second machine would share them with the first one.

## Premise

* Read before the first version: `app/src/site.ts` has the fixed paths.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app, disk.

## Approach

Give each machine an id when it is made. Use it in each path, lock, setting,
file name, control channel and in the address of the network card.

## Prove

```sh
node app/test/e2e.ts first tabs files
```

# T-017: One release manifest that the build writes and the page reads

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

The facts about the parts of a release are in several files and in URLs. A
machine does not know which release made it.

## Premise

* Built: `inputs.lock.json` names each input from outside.
* The owner of app/ defines the fields of the manifest.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app, scripts.

## Approach

One JSON file names each part (kernel, image, started machine, packs, SDK,
page) with its SHA-256, its size, its ABI ids and its role: needed for the
prompt, on demand, or for a visit without a network. The build writes it,
the page reads it, and the machine keeps the one that it was made with. CI
starts the packed site, writes a file, suspends, resumes, and reads the
file.

## Prove

```sh
app/build.sh all
node app/test/e2e.ts first resume
```

# T-018: The hash is the name of an image and of a pack

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** partial

## Problem

The copy of the image on the disk of the user has the URL of the image in
its identity. After a change of the address a good copy is thrown away.

## Premise

* Read before the first version: `mem/src/image.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: mem.

## Approach

Know an image and a pack by digest and size. A URL is only a place to get
them, and there can be several.

## Prove

```sh
node --test mem/test/image.test.ts
node mem/test/offline.ts
```

# T-019: One id for all that a snapshot depends on

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** partial

## Problem

A snapshot is compared with the build of the kernel, the processors, the
memory and the disks. A change of the devices or of the state of the SDK is
not seen.

## Premise

* Read before the first version: `mem/src/guard.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: mem.

## Approach

One restore id covers the variant of the kernel, the form of the state of
the SDK, and the set of devices. A snapshot with another id is not loaded,
and the machine boots from its disk.

## Prove

```sh
node --test mem/test/guard.test.ts
```

# T-020: One id for all that a pack depends on

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** partial

## Problem

A pack is taken when it compiles. A pack for another layout of the emulator
can compile too. The start waits for all packs.

## Premise

* Read before the first version: `app/src/session.ts`.
* Built: `aot/about.mjs` reads the id of a pack and of a kernel, and says if they
  fit. The build of the site refuses a pack that does not fit (`app/pack.ts`).
* The work belongs to the part: aot, app.

## Approach

One pack id covers the processor of the guest, the size of a code page, the
width of addresses, and the layout of the tables and helpers. A pack with
another id is left out. Packs never hold up the prompt.

## Prove

```sh
node app/test/e2e.ts first
```

# T-021: Updates keep the machine of a user as it is

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

A new version of the page changes the kernel under a machine that sleeps,
and removes the old one.

## Premise

* Read before the first version: `app/src/update.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app.

## Approach

The image under a machine never changes. Debian updates come with `apt`. A
new kernel starts at a clean restart, after a check point. The old release
stays until the new one gave a prompt. A new image is for new machines, or
for a move that the user starts.

## Prove

```sh
node app/test/limits.ts update
```

# T-022: A relay never sends the data of the guest two times

**Source:** Review of the design (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P0
**Effort:** S
**Status:** done

## Problem

When a relay fails, the first bytes of a connection go to the next one
again. If the target has them already, a request runs two times: a payment,
or a `git push`.

## Premise

* Read before the first version: `net/src/forward.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: net.

## Approach

After bytes of the guest can have reached the target, a lost link is a lost
connection. Try another relay only when the first one says that it did not
reach the target.

## Prove

```sh
node --test net/test/forward.test.ts
```

## Done

2026-12-23, `d573dc6`.

* `net/src/forward.ts`: a connection goes to another relay only while no byte
  of the guest was handed to a relay. Else the guest gets a lost connection,
  and the next connection to that target takes another relay.
* Reason, measured at the live relays: the default relay answers "opened"
  before its dial succeeded. A dead target and a lost answer end with the same
  words, `1011 write failed: Network connection lost.` So no words of the
  relay allow a second try.
* `net/src/uplinks.ts`: the bytes of the guest go only to the way that opened
  first.
* Tests: "a server that commits a request and loses its answer gets the
  request once" and the three tests after it. `node --test
  net/test/forward.test.ts`: 13 passed, 0 failed.

# T-023: The parts give codes, and only the page has sentences

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

English words decide about a new try, a normal end and the button that
erases the machine. A translation would change the behaviour.

## Premise

* Read before the first version: `app/src/words.ts` has most of the text of
  the page. Errors of the other parts are sentences.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: all parts.

## Approach

Each part gives a stable code with details. The page has one table of
sentences for each language.

## Prove

```sh
node --test app/test/unit/*.test.ts
```

# T-024: Named boot profiles

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P2
**Effort:** M
**Status:** open

## Problem

arm64, Debian, one processor and 32-bit memory are written in several parts.
Another choice would touch each of them.

## Premise

* Read: `app/pack.ts` and `app/src/disks.ts`.
* The work belongs to the part: app.

## Approach

The page chooses one profile by its name: processor of the guest, image,
variant of the kernel, width of memory, number of processors, size of
memory. The machine records what started. The choice of today stays the
default.

## Prove

```sh
node app/test/limits.ts memory
```

# T-025: Four operations on the guest, with a result

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

The step before a save runs on some ways to save only, and nobody reads its
result.

## Premise

* Read before the first version: `app/src/session.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app.

## Approach

Define check point, suspend, resume and new identity. Each has a step in the
guest and a result. Each way to save uses them.

## Prove

```sh
node app/test/e2e.ts job resume power
```

# T-026: An export that can start later and elsewhere

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

A file of today has the changes of the user, but not a complete statement of
the image that they need. It may not start next year.

## Premise

* Read before the first version: `disk/src/image.ts` and `app/src/store.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app, disk.

## Approach

Give the file a version, a list of what is in it, and the base that it
needs, or the base itself. An import goes to a new place, is checked, and
only then replaces something.

## Prove

```sh
node app/test/e2e.ts files
```

# T-027: Copies of a machine are different machines

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** partial

## Problem

Two machines that come from one started machine have the same id of the disk.

## Premise

* Read before the first version: `app/src/golden.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: disk, app.

## Approach

A copy gets a new id of the disk, a new address of the network card and a
new identity. It records its parent.

## Prove

```sh
node app/test/e2e.ts first
```

# T-028: Uplinks have names

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** done

## Problem

The port 1081 of the guest means "the first uplink". A new order changes the
way out of a program.

## Premise

* Built: several ways out at the same time. The names are in work.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: net.

## Approach

A port belongs to a named uplink and stays with it.

## Prove

```sh
node --test net/test/*.test.ts
```

## Done

2026-12-23, `d573dc6`.

* `doorPorts(names, saved)` of `net/src/doors.ts`: a name keeps its port in a
  new order and after a removal, and the port of a way that is gone goes to no
  other one. The page keeps the result with the machine. A port with no way
  is refused.
* `net/guest/bunix-wan` reads names with fixed ports, and `wansFile()` writes
  the lines of the ways of the page.
* Test: "a port stays with the name of its way". `node --test
  net/test/*.test.ts`: 65 passed, 0 failed, with a real Linux guest.

# T-029: Desktop protocol: version, abilities, display id

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P2
**Effort:** S
**Status:** partial

## Problem

The messages between the page and the desktop part use types from inside the
SDK and have no version.

## Premise

* Built: a version, abilities and display ids in the first message
  (`desktop/src/protocol.ts`).
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: desktop.

## Approach

Add own types for the sound. Refuse a version that is not known with a clear
code.

## Prove

```sh
node desktop/test/desk.ts
```

# T-030: The controller of a machine does not know the page

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P2
**Effort:** M
**Status:** open

## Problem

The part that starts, saves and wakes a machine reads the document of the
page. It cannot run in Node, in a native host or on a phone.

## Premise

* Read: `app/src/session.ts`.
* The work belongs to the part: app.

## Approach

Give visibility, workers and storage from outside. Run the same controller
in a test under Node.

## Prove

```sh
node --test app/test/unit/*.test.ts
```

# T-031: A system is a package, not a set of names in the page

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** L
**Status:** partial

## Problem

The page knows one system: Debian for arm64 on the Linux of podos. podos
gets a BSD kernel later, and users can get Ubuntu, Arch and others.

## Premise

* Read before the first version: `app/src/site.ts` and `app/pack.ts` name
  one kernel, one image and one started machine.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app, systems.

## Approach

A system has: the family and build of the kernel, the processor of the
guest, the base image, the started machine, the packs, the command line, the
roles of its devices, and a list of what it can do. The page shows a list of
systems. Debian is the default, and the first start keeps one button. Prove
it with Ubuntu, Arch and Alpine: none of them may need a change in the page.

## Prove

```sh
node app/test/e2e.ts first
```

# T-032: The page talks to the guest through one small contract

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

The page names units of systemd, paths in the guest, the user, the console
`hvc0` and devices.

## Premise

* Read before the first version: `app/src/session.ts` has the path of the
  snapshot script and names of units.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app, systems.

## Approach

Define these operations: ready, check point, resume, new identity, stop,
clock, clipboard, file in, file out, state of the memory. A program of the
system does them. The page knows no name from inside the guest.

## Prove

```sh
node app/test/e2e.ts first job power
```

# T-033: The page asks for abilities, not for Linux

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P2
**Effort:** M
**Status:** partial

## Problem

The page expects that each guest can give memory back, pause with stopped
programs, run containers and add a disk.

## Premise

* The abilities are not written down in one place.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app.

## Approach

Each ability is a flag of the system. For each one there is a slower way
that always works, for example a cold boot from the disk.

## Prove

```sh
node app/test/limits.ts memory
```

# T-034: Devices have roles

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** partial

## Problem

The page and the guest find a disk by its order or its letter. A new disk
changes the names of the others.

## Premise

* Read before the first version: `app/src/disks.ts`.
* Built: a first version came with the move (`T-002`). The part that owns it
  closes the entry with the commands of Prove.
* The work belongs to the part: app, disk.

## Approach

Give each disk a role: base image, changes, packages, seed. The page and the
guest find it by the role.

## Prove

```sh
node app/test/e2e.ts first resume
```

# T-035: The host does not know the file system

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P2
**Effort:** S
**Status:** open

## Problem

erofs, ext4 and the way to put a writable layer on top are choices of the
Debian image. UFS or another system needs others.

## Premise

* Read: the disk handles blocks only. `app/pack.ts` reads the header of the
  image for the bytes of a boot.
* The work belongs to the part: disk, app.

## Approach

The disk, the export and the cache of the image handle blocks. The numbers
that the page needs come from the release manifest (`T-017`).

## Prove

```sh
node --test app/test/unit/*.test.ts
```

# T-036: Checks that each system must pass

**Source:** Review of the design (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** open

## Problem

The 13 checks of the system in `PodUtils/podos` are for systemd and Debian.
Another system has no test.

## Premise

* Read: `scripts/live-test.mjs` uses systemd and a path of the Debian image.
* The work belongs to the part: systems.

## Approach

Split the checks: a general part (prompt, disk, network, save, resume, stop,
identity) and parts for systemd or for one distribution. The live test uses
the general part.

## Prove

```sh
node scripts/live-test.mjs http://localhost:8080/
```

# T-037: An import destroys the machine before the file is read to its end

**Source:** Review of the design (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P0
**Effort:** M
**Status:** open

## Problem

To open a backup formats the good disk and drops the saved memory first. A
bad file or a full disk then leaves nothing.

## Premise

* A code audit found it, and it was confirmed in the code (2026-12-23). A
  check of the file before the import makes the case of a bad file rare, but
  not that of a full disk.
* The work belongs to the part: disk, app.

## Approach

Import to a new place, check it, then switch, then remove the old one.

## Prove

```sh
node app/test/e2e.ts files
node app/test/limits.ts full
```

# T-038: Two small writes at the same time in one block: one is lost

**Source:** Review of the design (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P0
**Effort:** S
**Status:** open

## Problem

Two writes that each cover a part of the same 4 KiB block, and run at the
same time, read the same old block. The second one then removes the first.

## Premise

* Measured on 2026-12-23: 200 of 200 pairs lost one write in a direct test
  of the disk. Linux sends no such writes, because the disk says that its
  blocks have 4 KiB: 0 of 200 lost in a guest. Another system can send them.
* The work belongs to the part: disk.

## Approach

Put the writes to one block in an order, and add the case to the simulator.

## Prove

```sh
node --test disk/test/*.test.ts
node disk/test/sim.ts --cases 3000
```

# T-039: Faults of the log and of the match with a snapshot

**Source:** Review of the design (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** open

## Problem

1. A record of an unknown type ends the log, and all records after it are
   cut off. A newer version that adds a type loses data when an older one
   opens the disk.
2. A disk that was made larger still fits a snapshot from before.

## Premise

* Read: the first one in `disk/src/recover.ts`. The second one comes from a
  code audit and is not checked.
* The work belongs to the part: disk.

## Approach

Refuse to write when a record has a correct checksum and an unknown type
(`T-015`). Compare the size of the disk with the one in the snapshot.

## Prove

```sh
node --test disk/test/recovery.test.ts mem/test/guard.test.ts
```

# T-040: Faults of the page: parts, erase, copies of packs

**Source:** Review of the design (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** open

## Problem

1. A read of one byte from a file in parts gives 0 and not the byte.
2. "Erase" says that it is done, also when files stay.
3. The copy of one pack for visits without a network removes the other packs
   of the same build.
4. The same address can have parts of another size after a build with
   another `PART_MIB`.

## Premise

* A code audit found them. 1 to 3 were confirmed in the code on 2026-12-23.
  4 is not checked.
* The work belongs to the part: app.

## Approach

Correct each one with a test that fails before the change. Put the size of
the parts into the name of their directory.

## Prove

```sh
node --test app/test/unit/*.test.ts
node app/test/e2e.ts files
```

# T-041: Faults of the pack builder and of the clipboard of the desktop

**Source:** Review of the design (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P2
**Effort:** S
**Status:** partial

## Problem

1. The pack builder removes all files in the output directory that it gets.
2. Two writes to the clipboard of the guest get one answer, so the first one
   never ends.

## Premise

* A code audit found them. Point 1 is repaired: the builder makes a new
  directory of its own, and removes nothing of others. Point 2 is not checked.
* The work belongs to the part: aot, desktop.

## Approach

1. Write to a new directory, and refuse one that has other files. 2. Give
   each write a number, and answer with it.

## Prove

```sh
python3 -m compileall -q aot
node desktop/test/desk.ts
```

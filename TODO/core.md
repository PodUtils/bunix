The parts of the product. Each entry says what is built, what is measured, and
what is open.

# T-008: The page: from the first visit to a saved machine

**Source:** Research and first builds (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

A person must get from a click to a prompt, find the machine again on the next
visit, and be told in plain words what is wrong when the browser cannot run
Linux.

## Premise

* Built: the checks of the browser, the start from a golden machine, one tab
  at a time, sleep of a hidden page, save to a file and open, the setting of
  the relay and of the memory, the service worker, a new version of the page.
* Edge with "enhanced security" has no JSPI. The kernel cannot start there.
  The fault does not show on `localhost`.
* Not measured: Chrome and Edge on a weak laptop, Brave.

## Approach

Finish the end-to-end tests (first visit, tabs, jobs, power off, broken
parts, hosts with limits) and run the 13 checks of the system in the page.
Then test the archive of `T-005` on Windows.

## Prove

```sh
node app/test/e2e.ts
node app/test/limits.ts
node app/test/survive.ts browser 20
```

# T-009: The disk: no flushed write is lost, and the space goes back

**Source:** Research and first builds (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P0
**Effort:** M
**Status:** partial

## Problem

The disk of unkernel adds a file for each 8 MiB. Chromium does not make the
names of files durable, so a power cut can remove a file whose data is
durable. The data of a user is then damaged.

## Premise

* Built: a compressed log in a fixed pool of files with two checkpoints, in a
  storage bucket. A simulator, planted faults, kills of the browser and
  replayed power cuts test it.
* If both checkpoints are damaged, the disk does not open.
* Not measured: a real power cut on a PC.

## Approach

Keep the simulator in CI with a fixed seed, and run many seeds each night. Add
a way to read the files of a disk that does not open.

## Prove

```sh
node disk/test/sim.ts --cases 3000
node disk/test/plant.ts
node disk/test/power/cut.ts --host chrome
```

# T-010: Memory: give it back without a loss, also on a PC with 4 GB

**Source:** Research and first builds (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

A wasm memory never becomes smaller in Chromium. The tab of upstream stays at
683 MiB after a job of 300 MB.

## Premise

* Measured in Chromium 161 on Linux, one run for each value: 127 MiB at the
  prompt, 661 MiB after the job, 103 MiB after 60 s of idle time, pause 0.4 s.
  These runs used the disk and the test image of upstream.
* 270 random kills: 270 clean file systems, no wrong state.
* Not measured: Windows, a PC with 4 GB, the same runs with the disk of
  `T-009`.

## Approach

Repeat the table and the kills with the disk of `T-009` and the image of
`T-004`, then on Windows. Decide the memory of the guest for a PC with 4 GB
from these numbers.

## Prove

```sh
node mem/test/kill.ts 100
node mem/bench/memory.ts ours 'index.html?mem=512'
```

# T-011: Network for each visitor through the relay of PodUtils

**Source:** Research and first builds (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

A tab has no raw TCP. Without a relay, `apt` works only with a mirror that
allows web pages, and `ssh` does not work.

## Premise

* Built: the card of the guest, credit for each connection, DNS over HTTPS,
  plain `fetch()` for hosts that allow it, a client for a Wisp server, and
  a transport over the forward road of the relay of `PodUtils/podcrates`.
* Measured: a slow reader in the guest keeps 18 MiB in the page, against 1.8 GiB
  with the client of upstream after 16 s.
* Measured: of 589 mirrors of distributions, one allows a web page to read it.
* Measured on 2026-12-23: the default relay takes the connection of a page. One
  session carried 120 MiB at 15.5 MiB/s.
* The relay gives a token to anybody (`POST /v1/mint`, 72 h), but a page of
  another site cannot read the answer. So the site carries a file with a
  fresh token.
* The relay ends a connection with no payload for 180 s. The guest sees a
  normal end.
* Measured on 2026-12-23 in Chromium, over the live relay: `apt`, `git`, `npm`
  and `ssh` work. 120 downloads at the same time are complete. A page opens
  about 20 connections in a second.
* Built: several ways out at the same time (`net/src/uplinks.ts`). Measured:
  with one of two ways silent or dead, 104 of 104 requests succeed, the
  slowest in 1.0 s.
* Built, off by default: `bunix-wan warp-on` gives UDP to the guest through
  Cloudflare WARP. Measured: the first request after 4.2 s, 1.3 s with a saved
  device; 4 times the CPU time of the relay.
* An outside review of `net/` gave 12 findings on 2026-12-23. Eleven are repaired,
  each with a test that failed before. One is no fault: a GET with no
  secret to a package host can go out two times. Two more reviews read the
  repairs and gave 21 findings; the ones that hold are repaired in the same way.
* Not measured: many visitors at the same time, and a weak PC.

## Approach

1. The page uses the relay as its default way out. A person can name another
   relay, or none.
2. A workflow asks the relay for a token each day and publishes the file
   relay.json with the site. The token never goes into the repository or
   into a log.
3. Then several ways out at the same time, and the loss of one of them.

## Prove

```sh
node --test net/test/forward.test.ts
node app/test/net.ts relay
```

# T-012: Packs: translated code for the common programs

**Source:** Research and first builds (2026-12-23)
**Category:** feature
**Milestone:** M2
**Priority:** P1
**Effort:** L
**Status:** partial

## Problem

Programs of the guest compute 4 to 9 times slower than native. The compiler of
`kwemu` sees one small region at a time, and starts late.

## Premise

* Measured in Chromium 161: with packs, CoreMark is 2.07 times faster, a loop of
  the shell of BusyBox 2.47, a loop of `bash` 3.01, Lua 1.9. The programs ran
  in a test harness, not under the kernel.
* All registers and the memory are compared with the reference interpreter,
  with random programs and stops at each point: no difference is known.
* A pack for all of BusyBox has 25 MB, and for the code that a profile saw
  0.7 MB. So a pack needs a profile.
* The change of `kwemu` belongs to `PodUtils/podos`.
* Built since then: `aot/make.sh` makes a pack from an image and a profile, names
  its source packages, and checks it against the kernel. The pack of the web
  image has 734 code pages and 4.3 MB.
* Two faults of the translator were repaired. With one of them, a program of the
  guest could reach the memory of its kernel. So no pack from before
  2026-12-23 11:00 UTC may go public.

## Approach

Run the packs under the real kernel. Make a profile of the boot, the shell,
`apt` and Python. Load a pack from the site by the hash of its content, and
measure the memory that it costs.

## Prove

```sh
sh aot/test/points.sh
node bench/run.mjs --targets unkernel-debian,own-debian --profile L4
```

# T-013: The desktop of the guest on the page

**Source:** Research and first builds (2026-12-23)
**Category:** feature
**Milestone:** M3
**Priority:** P2
**Effort:** L
**Status:** partial

## Problem

A person wants programs with windows, for example a browser in the guest.

## Premise

* Built: the picture of the guest on a canvas, keyboard, mouse, clipboard,
  sound, and an agent in the guest for the size of the screen.
* Not measured: the memory and the speed of a desktop with a browser.

## Approach

Join the part with the page (the directory `desktop.json` of the build). Choose
the window manager and the browser of the image by their memory. Measure the
time from a key to the picture.

## Prove

```sh
node desktop/test/desk.ts
```

# T-014: Numbers from a real weak laptop, and of our own runtime

**Source:** Research and first builds (2026-12-23)
**Category:** measurement
**Milestone:** M2
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

All numbers come from servers. The product is for laptops with 4 to 8 GB, old
processors and slow disks. The claims against upstream need runs of both in
the same session.

## Premise

* Built: a harness for Linux and Windows that checks each output, and gives
  the median and the spread. 7 runs on Windows Server 2022 exist for upstream.
* On a shared host it cannot show a difference below 20 percent for most
  checks.
* Not measured: our runtime, and any laptop.

## Approach

Add the page of the product as a target. Run upstream and the product in turns.
Then ask for one run on a laptop with 4 GB, with a script of one line.

## Prove

```sh
node bench/selftest.mjs unit
node bench/run.mjs --targets unkernel-debian,own-debian --profile L4
```

# T-042: Setup: choose a system, packages and features, as in the installer of a Linux ISO

**Source:** The owner (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** L
**Status:** partial

## Problem

Each new user gets the same Debian with a terminal. The user cannot choose
another system, a desktop, or programs, and there is no way to add them later
in the page.

## Premise

* The ruling "Setup" in `docs/decisions.md`: a slow first visit is fine, later
  starts must be quick.
* A release already lists its systems and parts with their hashes (`T-017`,
  `T-031`).
* Measured on 2026-12-23 in Chromium: after 50 s of quiet, 0 of 10 later visits
  went on from the saved memory. Each one booted, 5.3 s to an answer.
* Not measured: a base image with two or more layers of features, and the
  package database after them.

## Approach

1. A part of its own (branch setup) with the steps: check of the PC, system, use, features,
   settings, summary, progress, ready. The same steps add features, a second
   system or an upgrade later.
2. A feature is a layer that a build made and checked, not an installation in
   the guest. A choice that the build did not check is not offered.
3. The choices are a small file without secrets. The state of a setup is in
   the record of the machine, so that it goes on after a closed tab.
4. An upgrade makes a new machine beside the old one, and the old one stays
   until the user removes it.

## Prove

```sh
node scripts/compare-site.mjs later app/dist
node scripts/live-test.mjs http://localhost:8080/
```

# T-043: One name for each system: bunix-IMAGE-VERSION-EDITION

**Source:** The owner (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** S
**Status:** open

## Problem

The image has the name `web-13.8-HASH`, the page says "Linux in this tab", and
an archive of a release has the name of its tag. A user cannot see that these
are the same system.

## Premise

* The ruling "Names" in `docs/decisions.md`. Examples: bunix-debian-13.8-desktop,
  bunix-alpine-3.25-terminal.
* Read: `scripts/release-assets.sh` names the archive after the tag.

## Approach

The release manifest has the name of each system. The page, the setup, a saved
file, a recipe and the files of a release take it from there. Beside it is one
plain line: from which project the packages come, and that this project did
not make or approve bunix. No logos of the projects.

## Prove

```sh
node --test app/test/unit/*.test.ts
sh scripts/verify-release.sh TAG
```

# T-044: One design for all pages, with a small 3D scene

**Source:** The owner (2026-12-23)
**Category:** feature
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

The front page, the setup and the frame of the running Linux have no common
design.

## Premise

* The ruling "Design" in `docs/decisions.md`.
* The page must start on a PC with 4 GB and an integrated graphics chip.

## Approach

A part of its own (branch design): tokens, one style sheet, the scene, and a test
that holds a budget for bytes, memory and time of a frame. The other parts keep
colours and sizes out of their code. The scene stops while Linux runs or when
the user asks for less motion.

## Prove

```sh
sh scripts/test.sh types unit
node scripts/live-test.mjs http://localhost:8080/
```

# T-045: The page compares each byte that it runs, and an update cannot mix two builds

**Source:** Review of the way from the build to the user (2026-12-23)
**Category:** defect
**Milestone:** M1
**Priority:** P1
**Effort:** M
**Status:** open

## Problem

1. The page compiles the kernel and the packs from an answer of the network that
   it did not compare with the hash. An earlier check of another answer does
   not help, and the cache keeps a bad file for a year.
2. A script of the runtime that is not in the cache comes from the network with
   no check.
3. The service worker fetches the page, `site.json` and the scripts one by one.
   A deployment between two of them can put files of two builds into one cache.
   An old tab can ask for a script of its build after the host dropped it.

## Premise

* Read: `app/src/content.ts`, function `wasm`, and `app/src/sw.ts`. Points 1
  and 2 are certain from the code. Point 3 is a race that nobody saw.
* The page itself and `site.json` come from the host with no signature, so
  these checks help against a damaged file and against another mirror, not
  against the owner of the host.

## Approach

1. Compile and hash the same answer at the same time (a second reader of the
   stream), and use the module only when the hash is right. V8 then keeps its
   code. After a wrong hash, ask again with `cache: "reload"`, then the next
   mirror.
2. Give a runtime script only when its part was checked.
3. The service worker compares the shell with a list of hashes of its build
   before it becomes active. The host keeps `p/BUILD/` of the last builds.

## Prove

```sh
node --test app/test/unit/*.test.ts
node app/test/limits.ts update
```

# Design

What `bunix` is made of, why, and what it cannot do. Each number has its
machine. "Not measured" means that nobody measured it.

## Goal

A person opens a page in Chrome, Edge or Brave on a weak PC (4 to 8 GB of
memory, 2 to 4 old cores, often a slow disk). The person then has a real
Linux:

* systemd as PID 1, a real distribution, its normal package manager;
* little load on the processor, and honest numbers against native;
* memory only while it is needed, and given back after that;
* a disk that grows and shrinks, and that survives a crash of the tab, of
  the browser and of the PC;
* a network and devices;
* no installation, no administrator, no virtual machine.

## Base

`pithings/unkernel` compiles Linux 7.3 to wasm with a real memory management
unit. Only the programs of the guest are emulated: `kwemu` is an arm64
processor with a compiler to wasm. The reasons for this base:

* The kernel itself runs close to native speed. An emulator of a whole
  machine emulates the kernel too.
* It keeps fork, signals, `mprotect`, control groups and namespaces.
  systemd needs them. Projects that compile each program to wasm are
  faster, but each program must be built again, and none of them runs
  systemd.

The defaults: the kernel with 32-bit memory, one processor on a weak PC, 384
to 512 MiB of memory for the guest.

## How it works

```
tab: page (app/src/main.ts)  --- service worker (sw.js): the files of one build
 |    setup, terminal, menu, desktop view; no Linux code runs here
 |
 +- kernel worker (vm-worker)    Linux 7.3 as wasm; kwemu runs the programs
 |     +- cpu worker             one processor in the public site
 |     +- disk (disk/)           compressed log in OPFS; a flush worker
 |     +- saved memory (mem/)    snapshot in OPFS
 +- net worker                   the host side of the network
 +- load and files workers       downloads of setup; save to a file

host of the site: static files, /relay.json, /r/c/ (deploy/worker.ts)
relay (PodUtils/podcrates): raw connections of the guest
```

A start:

1. The page checks the browser. It reads `site.json` and the release.
2. First visit: setup (`app/src/setup/`) loads the image and the layers that
   the choice needs, starts Linux from a started machine of the build, makes
   the settings, installs and tests programs, saves and opens again.
3. Later visit: Linux goes on from its saved memory when no disk was written
   after the save (`mem/src/guard.ts`). Else it boots from its disk. A boot
   keeps the files and loses the open programs.
4. A quiet Linux is saved after some seconds and stands still (`mem/src/plan.ts`).
   This gives memory back.

The release and its parts:

* A **release** is `c/HASH/release.json`. It names each part (kernel, image,
  layers, started machine, pack, runtime, desktop) by its SHA-256. The page
  uses no byte before it compared the hash.
* The **image** is Debian as a read-only EROFS file system. A **layer** is a
  further read-only disk for a set of programs (desktop, Firefox, office). The
  **data disk** holds all changes. A machine keeps its image and layers for its
  whole life.
* The **kernel** is one wasm file. The programs of the guest are arm64 code.
  `kwemu` in the kernel interprets and compiles them. A **pack** has common
  code translated before (aot/).
* A **saved file** (`.bunix`, `app/src/envelope.ts`) has the data disk, and the
  image if the user chose the whole system. A **setup file**
  (`NAME.bunix.json`) has the choices only.
* The **relay**: `relay.json` of the site has hosts and a token that the
  Worker renews. The page's client is `net/src/forward.ts`.

## Where each part is

| Path | What | Decision |
| --- | --- | --- |
| app/src/ | The page: checks, start, session, saves, machines, menu, service worker, words | A site of static files, installable |
| app/src/setup/ | Setup, later changes of programs, setup file | |
| app/systems/ | One directory for each system; the site has `debian` | The page knows no path or user of a guest |
| app/build.sh, app/pack.ts, app/make-golden.ts, app/make-features.ts | The build of the site, the started machine, the trials of programs | |
| features/ | What a person can choose | A choice is offered only after a trial |
| disk/ | The disk | A compressed log in a fixed pool of files, two checkpoints. No file is made or removed after the format, because the browser does not make file names durable |
| mem/ | Snapshots, the return of memory, the image cache | The root image is read by range and kept on disk. Memory goes back by a snapshot without the free pages |
| net/ | The network of the guest | A transport interface with credit for each connection. Ways out: forward relay, host sockets, Wisp, Tailscale, plain `fetch()` |
| desktop/ | Screen, input, clipboard, sound, and the features of the desktop | X in the guest, Mesa in software |
| aot/ | The translator | Whole functions go through LLVM. A pack is found by the hash of each 4 KiB page of code |
| sdk/patches/ | Changes to the JavaScript SDK of unkernel | |
| design/ | Look, fonts, pictures of setup | |
| bench/ | Benchmark and scoreboard | The same commands run native, in upstream and here |
| deploy/ | Worker, deployment, way back | |
| scripts/, tools/ | Inputs, checks, publication, gate on a machine of our own | |
| crates/bunix-todo/ | The checker of `TODO/` | |

The guest is not in this repository: kernel, kernel patches, `kwemu`, images
and the program `guest` in Linux are in `PodUtils/podos`
(`inputs.lock.json` names the commit).

The defaults: a kernel with 32-bit memory, one processor, 384 MiB of memory
for Linux with text only and more with a desktop.

## Rules between the parts

1. The runtime does not know that it is in a tab. Disk, network, image,
   console, memory and devices are interfaces.
2. Each part works alone with the SDK of upstream.
3. A snapshot is valid only with the exact disk generation that it was made
   with. In doubt the snapshot is thrown away and the system boots from the
   disk.
4. A translated page of code is valid only while its content is the content
   that was hashed. In doubt `kwemu` runs the page.
5. Changes to upstream are patch files against the pinned commit.

## Delivery

The site is the product. A program of our own with a browser inside gives
no gain in speed and costs memory. Memory that the host adds beside an open
Edge with 5 pages (private working set in MiB, median of 5 runs, Windows
Server 2022, 8 processors, 2026-12-23):

| Host | At the prompt | After work |
| --- | --- | --- |
| Tab | 107 | 178 |
| Electron | 145 | 229 |
| Electron with an add-on that returns memory (3 runs) | 150 | 152 |
| Edge with `--app` and its own profile | 218 | 252 |

These things can change the decision: a real break of a feature that the
page uses (JSPI, `SharedArrayBuffer`, OPFS), or a gain that a tab cannot
have.

Two other engines were tested and not taken:

* gVisor on Windows without a hypervisor computes near native speed, but the
  start of a program took 100 ms there, against 1 ms for the kernel in wasm.
* User-Mode Linux needs a Linux host.

## Limits

* An emulated program does not reach native speed. A web page has no access
  to the virtualisation of the processor. In Chromium 161, with a perfect
  translator, CoreMark reaches 0.39 of native speed, LZ4 0.43 and Lua 0.30
  (upper limits, measured with the address check that the kernel needs).
* Chromium does not return parts of a live wasm memory. The return of memory
  costs a pause of 0.3 to 0.4 s.
* A tab has no raw TCP. Connections to hosts that do not allow web pages go
  through a relay on a server. The relays belong to `PodUtils/podcrates`.
* Edge with "enhanced security" does not run the kernel (no JSPI): in the
  strict mode on each site, and in the balanced mode on a site that is new to
  the user. The page must say so and explain the exception.
* Brave, Firefox and Safari are not tested. Without `WebSocketStream`
  (Firefox, Safari) a page cannot stop a sender that is too fast.
* A laptop with 4 GB is not measured. The numbers come from servers with
  limits.
* One processor. No GPU of the PC. No programs for x86-64.

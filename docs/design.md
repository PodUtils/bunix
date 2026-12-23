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

## Parts

| Part | Decision |
| --- | --- |
| Translator (aot/) | Whole functions of the guest go through LLVM before they run. The result is kept in packs of a few MB. A pack is found by the hash of each 4 KiB page of code, so no path and no ELF file is trusted. The code runs under the real memory management unit, and can return to `kwemu` at each instruction. |
| Disk (disk/) | A compressed log in a fixed pool of files, with two checkpoints. No file is made or removed after the format, because the browser does not make file names durable. |
| Image and memory (mem/) | The root image is read by range and kept on disk, not in memory. Memory goes back by a snapshot without the free pages: the worker of the kernel ends, and a new one goes on from the snapshot. |
| Network (net/) | The card of the guest and a transport interface with credit for each connection. Ways out: host sockets, a Wisp server, Tailscale, plain `fetch()` for hosts that allow it. The relays belong to `PodUtils/podcrates`. |
| System | Debian 13 with stock systemd, the kernel options and a golden snapshot with a new identity for each user. `PodUtils/podos` owns it. |
| Desktop (desktop/) | The screen, the input, the clipboard and the sound of the guest on the page. |
| Page (app/) | A site of static files that can be installed as an app of the browser. |
| Benchmark (bench/) | One harness. The same commands and inputs run native, in the page of upstream and in our page. |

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

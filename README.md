# bunix

A real Linux in a browser tab: Debian 13 with systemd, its package manager
and its services. A person opens a page and has it. Nothing is installed,
and the state stays on the disk of that person.

The kernel is Linux 7.3, compiled to wasm with a real memory management
unit (from [unkernel](https://github.com/pithings/unkernel), built and
patched by [podos](https://github.com/PodUtils/podos)). Only the programs of
the guest are emulated.

## Status

**Beta: 0.1.0 beta 1, 26 December 2026.** It is at <https://bunix.ajam.dev>.
The page still calls itself a test version, and it is one: an update can make
a Linux that you set up unusable. Save what you need to a file.

Development pauses here. [docs/status.md](docs/status.md) says what is done,
what is not, and which faults are open.

## What works now

| Part | State |
| --- | --- |
| Linux | Debian 13 with systemd on a kernel 7.3 with a memory management unit. It boots with no failed unit. In 13 groups of checks (sockets, timers, control groups, sandbox options, sessions, journal, containers, `apt`), 12 pass (2026-12-23). `IOWeight=` does not work. |
| Setup | One button installs what the page recommends for your PC: on a PC with more than 4 GB, Debian with a desktop and Firefox; else Debian with text only. Or choose programs, language, keyboard, time zone and memory. Setup goes on after a closed tab or a lost line. |
| Desktop | A dock, a file manager, a text editor and Firefox. On request LibreOffice, a picture viewer, a paint program, a media player and a screen reader. |
| Programs | **Add or remove programs** changes the choice later. `apt` works too. |
| Start | A later visit goes on where you were: the same programs, open. |
| Disk | A compressed log in the storage of the browser. A simulator, kills of the browser and replayed power cuts test it. |
| Memory | When Linux rests, the page gives memory back to the PC. |
| Copies | Several Linuxes in one browser. Save one to a file, and open it on another PC. A setup file makes the same Linux again. |
| Network | A network card, DNS and TCP. The way out goes through the public relay of `PodUtils` (`T-011`). |

## Start

1. Use Chrome or Edge 137 or later on a PC.
2. Open <https://bunix.ajam.dev>.
3. Choose **Install the recommended Linux**, or **Install text only**. The
   page names the download and the space on the drive before you choose.
4. Wait, then choose **Open Linux**. A desktop starts with
   **Start desktop**.
5. Later, open the same address.

## Keep your Linux

Your Linux is data of the website in your browser. **Clearing the data of the
site deletes it.** The browser can also delete it when the drive is full.

To keep a copy, open **More**, then **Save to a file**, and choose a folder.
The file (`.bunix`) has the disk with your files, programs, passwords and
keys. It is not encrypted. Choose to include the whole system if the file must
open without the site's copy of the system. To open it, use the page on any PC.
[docs/files.md](docs/files.md) has the details.

## How fast it is

Measured on 2026-12-25 on the release before the beta (build c9d795dae644),
3 rounds, medians. The line of the first visit is limited to 20 Mbit/s and
40 ms. The machines are a Windows runner of GitHub (Edge 159) and a Linux
server (Chromium 161). No laptop is measured.

| What | Text only | With desktop and Firefox |
| --- | --- | --- |
| First visit: click to the first answered command | 21 s | 161 to 166 s (measured on an earlier build) |
| Downloaded before that answer | 41 to 44 MB | about 360 MB |
| Downloaded in all | about 186 MB | about 465 MB |
| Later visit: page to answer | 1 to 1.5 s | the desktop comes back about 0.4 s after Linux |
| A start from the disk, without the saved memory | 3.3 to 5.3 s | not measured |

* The desktop opens in about 3 s.
* The very first start of Firefox takes about a minute. On a test host with
  one full processor its toolbar came after 77 s (median of 3 runs, 40 to
  81 s). A weak laptop can be slower.
* Memory of the browser at rest: about 170 to 270 MiB with text only in Edge,
  about 375 MiB in Chromium on Linux.

The kernel is fast. Programs that compute are slow, because they are
emulated. Time against the same program native on the same PC (Windows
Server 2022, Xeon 8559C with 2 processors, Edge 159 without a window, median
of 7 runs, 2026-12-23, the kernel of upstream without our translator):

| Task | Times slower than native |
| --- | --- |
| CoreMark | 8.6 |
| SQLite (speedtest1) | 7.2 |
| gzip | 8.7 |
| sha256sum | 4.5 |

On the same PC, the first import of `json`, `ssl` and `asyncio` in Python took
2.2 s. A pack of translated code ([aot/](aot/README.md)) is in the site and
makes some common programs faster; its gain in the product is not measured
here.

## Limits

* When your Linux moves to another tab, or when you open it again later,
  downloads and other connections that were running stop. Start them again.
  "Sleep" in the same tab does not cut them.
* If the browser dies in the moment when `apt` in the terminal writes the files
  of a package, `apt` can refuse all work after it, as on a PC that loses its
  power. `sudo apt -f install` repairs it. Setup repairs this by itself.
* If the browser closes or crashes while bunix adds or removes a program, for
  example Office, the change stops halfway. At your next visit, choose
  "Continue": bunix then finishes it. Linux first repairs its programs, and
  that can take a minute.
* After such a removal, some parts of the program can stay, because Linux
  cannot tell whether you still need them. They do no harm.
* The beta finishes such a removal. An earlier version of bunix did not: it
  said that the removal was finished, but parts of the program stayed, and
  `apt` can refuse to work in that Linux. Your files are safe. This repairs it
  in the terminal: `sudo dpkg --configure -a && sudo dpkg --purge --pending`.
* After the drive was full, `apt` can say for about a minute that it is locked,
  because Linux repairs its packages. Wait, then try again.
* If the drive of the PC changes a stored byte by itself, Linux never gets the
  wrong byte: it loads that part again. Without internet, the program that
  reads it waits until the internet is back.
* The browser must have JSPI. Chrome and Edge 137 or later have it. Only
  Chromium and Edge are tested. Brave, Firefox and Safari are not tested.
* Linux has one processor, and at most 3.5 GB of memory (fewer on a small PC).
* Programs for x86-64 do not run. The system is for arm64.
* The only system is Debian. The interface of the page is in English.
* PC folders, the camera, the microphone, printers and USB devices cannot be
  used from Linux.
* Edge with "enhanced security" blocks the kernel: in the strict mode on each
  site, and in the balanced mode on a site that is new to the user. The page
  explains how to make an exception for it.
* No laptop with 4 GB is measured.
* The browser can delete the data of a site when the disk of the PC is full
  and the page has no permission to keep it. Save the machine to a file if
  it matters.
* No graphics acceleration is tested.
* On a slow PC, a tab that you close during the first save can lose the
  programs that were open. Your files are safe.
* A tab that you close about 2 seconds after your Linux came back can lose the
  programs that were open. Your files are safe. In a test with a slow drive
  (5 MB/s), 40 of 40 such closes lost them, and on a quick PC 0 of 8. When your
  Linux comes back, leave it alone for about 10 seconds before you close the
  tab, on a slow PC for 15. Then it is saved again. A click does not make this
  shorter.
* If the browser or the PC ends hard within a few seconds of your return, or of
  Linux doing something, open programs can be lost. Your files are safe.
* On a slow PC, the very first line of the terminal can show characters that
  you did not type, such as `R;80R`. Press Ctrl+C, then type your command.
* When Linux starts from the disk and your login file is slow, do not paste
  several lines before the prompt: the first one can run before you press
  Enter.
* If you change the relay while Linux runs, connections that wait can still go
  out through the new relay. Restart Linux after the change.

Known limits of the desktop:

* A Linux that an earlier version set up keeps its old desktop, also after an
  update: a pen can lose the first line, only one program at a time has sound,
  and "Screen reader" is not offered. Set up a new Linux to get the repairs.
* A Linux with text only cannot get a desktop later. The page says so before
  you install it. Set up another Linux with a desktop for that.
* Look at what you typed in the first seconds after the desktop came back. While
  Linux is saved, a letter can come two times (1 of 144 lines in a test), and
  one time in our tests some letters were lost.
* A screen reader of your PC (Narrator, NVDA, VoiceOver) sees only a picture
  of the desktop.
* The graphics are drawn by the processor. Video and 3D are slow.
* To hear the programs of the desktop, choose "Screen reader" in setup. Our
  tests pass with it, but no person who needs one has tried it.

## Build it

[docs/maintenance.md](docs/maintenance.md), "Build and test", has all steps.
In short, on Linux (x86-64) with git, Node 24 and `patch`:

```sh
sh scripts/setup.sh npm unkernel zig site chromium   # each input is pinned
. ./scripts/cloud-env.sh
sh app/build.sh all                                  # the site is in app/dist
node app/serve.ts                                    # http://localhost:8080/
sh scripts/test.sh                                   # tests that need no kernel
node scripts/live-test.mjs http://localhost:8080/ "$CHROME"
```

`inputs.lock.json` names each input from outside: the source of the SDK, the
kernel and the image of podos, and the compiler. Each part has a README:
[app](app/README.md), [disk](disk/README.md), [mem](mem/README.md),
[net](net/README.md), [bench](bench/README.md).

## Report a fault

Open an [issue](https://github.com/PodUtils/bunix/issues). Write the browser
and its version, the system and its memory, what you did, and what you saw.
Development pauses, so an answer can take long.
Do not put passwords or a saved machine into an issue. For a security fault,
read [SECURITY.md](SECURITY.md).

## Documents

| Document | For |
| --- | --- |
| [docs/status.md](docs/status.md) | What works, what does not, open faults |
| [docs/design.md](docs/design.md) | How it works, and where each part is in the tree |
| [docs/maintenance.md](docs/maintenance.md) | Build, test, release, way back |
| [AGENTS.md](AGENTS.md) | Rules for agents, and how to start after the pause |
| [TODO/PROGRESS.md](TODO/PROGRESS.md) | The next steps |
| [docs/files.md](docs/files.md), [docs/setup-file.md](docs/setup-file.md) | Saved files and setup files |
| [docs/hosting.md](docs/hosting.md), [THIRD_PARTY.md](THIRD_PARTY.md), [SECURITY.md](SECURITY.md) | Hosts, licences, security |

## License

0BSD ([LICENSE](LICENSE)). Parts of other projects keep their licences:
[THIRD_PARTY.md](THIRD_PARTY.md).

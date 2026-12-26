# bunix

A real Linux in a browser tab: Debian 13 with systemd, its package manager
and its services. A person opens a page and has it. Nothing is installed,
and the state stays on the disk of that person.

The kernel is Linux 7.3, compiled to wasm with a real memory management
unit (from [unkernel](https://github.com/pithings/unkernel), built and
patched by [podos](https://github.com/PodUtils/podos)). Only the programs of
the guest are emulated.

## Status

**In work: there is no release.** All that is public now is for tests.
Paths, names and formats change without a migration until the first beta
([docs/before-beta.md](docs/before-beta.md)).
[TODO/PROGRESS.md](TODO/PROGRESS.md) has the state and the order of the
work.

## What works now

The numbers of this table come from Linux servers (Xeon with 8 shared
processors, Chromium 161 without a window, 2026-12-23). They are single runs
if a line does not say more.

| Part | State |
| --- | --- |
| systemd | It boots with no failed unit. 13 groups of checks (sockets, timers, control groups, sandbox options, sessions, journal, containers, `apt`): 12 pass. `IOWeight=` does not work, because the kernel has no scheduler with weights. |
| Setup | Like the installer of a Linux on a PC, but with one button: it loads Debian, starts it, makes the settings, checks it, saves it, and opens it again. Or choose the programs, the language, the time zone and the memory. Setup goes on after a closed tab or a lost line. From the click to the first answered command: about 30 s on a line of 20 Mbit/s, with 43 MB of 173; the rest comes while the user works. One browser can have several Linuxes, with a start page, and programs can be added and removed later. |
| Start | A later visit goes on where the user was: 1.1 s from the page to the first answer of the shell (Edge 159 on Windows and Chromium, median of 3 rounds). 20 of 20 visits after a killed browser and 20 of 20 after a closed window went on (Edge). |
| Disk | A compressed log in the storage of the browser. A simulator, kills of the browser and replayed power cuts test it. |
| Memory | After a job of 300 MB in the guest, the tab goes from 661 MiB back to 103 MiB within 60 s, with a pause of 0.4 s. |
| Snapshots | 270 random kills of the tab or the browser gave no damaged file system and no wrong state. |
| Network | The guest has a network card, DNS and TCP. The way out goes through the public relay of `PodUtils`. It is in work (`T-011`). |
| Desktop | Choose it in setup: a desktop with a dock, a file manager, a text editor and Firefox, and on request programs for documents, pictures, music and video, and a screen reader. Add or remove programs later, also from the menu of the page. Known limits: see below. |

## How fast it is

The kernel is fast. Programs that compute are slow, because they are
emulated. Time against the same program native on the same PC (Windows
Server 2022, Xeon 8559C with 2 processors, Edge 159 without a window, median
of 7 runs, the kernel of upstream without our translator):

| Task | Times slower than native |
| --- | --- |
| CoreMark | 8.6 |
| SQLite (speedtest1) | 7.2 |
| gzip | 8.7 |
| sha256sum | 4.5 |

* On the same PC, the first import of `json`, `ssl` and `asyncio` in Python
  takes 2.2 s, and the tab needs 108 MiB more than an empty tab at the
  prompt.
* The start of a small program takes 0.7 to 1.0 ms for BusyBox (the same
  Windows server, the kernel in Node), and about 3 ms for an empty program
  in the page (the Linux server, 2 processors).
* A translator that prepares the code of common programs makes CoreMark 2.1
  times and a loop in `bash` 3 times faster. This was measured in Chromium
  161 on the Linux server, in a test harness. It is not part of the product
  (`T-012`). `docs/design.md` gives the upper limits.

## Limits

* When your Linux moves to another tab, or when you open it again later,
  downloads and other connections that were running stop. Start them again.
  "Sleep" in the same tab does not cut them.
* If the browser dies in the moment when `apt` in the terminal writes the files
  of a package, `apt` can refuse all work after it, as on a PC that loses its
  power. `sudo apt -f install` repairs it. Setup repairs this by itself.
* If the browser closes or crashes while bunix removes a program, for example
  Office, the removal stops halfway. After "Continue" the page says that it is
  finished, and that is wrong: parts of the program stay on the drive, and
  `apt` can refuse to work. Your files are safe. This repairs it in the
  terminal: `sudo dpkg --configure -a && sudo dpkg --purge --pending`.
  Until bunix does it by itself, leave the tab open until the removal ends.
* If the storage of the browser is full during the first setup, setup stops
  and the page does not say why. If nothing moves for some minutes, look
  whether the drive of the PC is full.
* After the drive was full, `apt` can say for about a minute that it is locked,
  because Linux repairs its packages. Wait, then try again.
* If the drive of the PC changes a stored byte by itself, Linux never gets the
  wrong byte: it loads that part again. Without internet, the program that
  reads it waits until the internet is back.
* The browser must have JSPI. Chrome and Edge 137 or later have it. Only
  Chromium and Edge are tested. Brave, Firefox and Safari are not tested.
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

Known limits of the new desktop:

* A Linux that an earlier version set up keeps its old desktop, also after an
  update: a pen can lose the first line, only one program at a time has sound,
  and "Screen reader" is not offered. Set up a new Linux to get the repairs.
* A Linux with text only can get a desktop later, under "Add or remove
  programs". That needs the internet, a few minutes and one restart of Linux.
* If the browser closes while programs are being added or removed, choose
  "Continue" at your next visit. Linux finishes the change from where it was.
* Look at what you typed in the first seconds after the desktop came back. While
  Linux is saved, a letter can come two times (1 of 144 lines in a test), and
  one time in our tests some letters were lost.
* The very first start of Firefox takes about a minute, and longer on a weak
  laptop. The desktop itself opens in about 3 s.
* To hear the programs of the desktop, choose "Screen reader" in setup. Our
  tests pass with it, but no person who needs one has tried it.

## Try it

The test site is <https://bunix.ajam.dev>. Do not keep anything in it that
you need: an update can make a machine unusable. Setup loads about
45 MB before Linux is ready: about 30 s on a line of 20 Mbit/s. The other
130 MB come while you use it, and then it starts without internet. Later
visits start from what the browser has saved.

A release will be an archive of static files with a small server script:
unpack, run, open `http://localhost:8080/` (`T-005`).

## Build it

On Linux (x86-64) with git, Node 24 and `patch`:

```sh
sh scripts/setup.sh npm unkernel zig site chromium   # each input is pinned
. ./scripts/cloud-env.sh
sh app/build.sh all                                  # the site is in app/dist
node app/serve.ts                                    # http://localhost:8080/
sh scripts/test.sh all                               # tests that need no kernel
node scripts/live-test.mjs http://localhost:8080/ "$CHROME"
```

`inputs.lock.json` names each input from outside: the source of the SDK, the
kernel and the image of podos, and the compiler. Each part has a README:
[app](app/README.md), [disk](disk/README.md), [mem](mem/README.md),
[net](net/README.md), [bench](bench/README.md).

## Report a fault

Open an [issue](https://github.com/PodUtils/bunix/issues). Write the browser
and its version, the system and its memory, what you did, and what you saw.
Do not put passwords or a saved machine into an issue. For a security fault,
read [SECURITY.md](SECURITY.md).

## Documents

* [AGENTS.md](AGENTS.md)
* [docs/design.md](docs/design.md)
* [docs/before-beta.md](docs/before-beta.md)
* [docs/hosting.md](docs/hosting.md)
* [docs/HANDOFF.md](docs/HANDOFF.md)
* [docs/decisions.md](docs/decisions.md)
* [docs/hosted-sessions.md](docs/hosted-sessions.md)
* [docs/maintenance.md](docs/maintenance.md)
* [TODO/PROGRESS.md](TODO/PROGRESS.md)
* [TODO/ROADMAP.md](TODO/ROADMAP.md)
* [THIRD_PARTY.md](THIRD_PARTY.md)
* [SECURITY.md](SECURITY.md)

## License

0BSD ([LICENSE](LICENSE)). Parts of other projects keep their licences:
[THIRD_PARTY.md](THIRD_PARTY.md).

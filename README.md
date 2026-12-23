# bunix

A real Linux in a browser tab: Debian 13 with systemd, its package manager
and its services. A person opens a page and has it. Nothing is installed,
and the state stays on the disk of that person.

The kernel is Linux 7.3, compiled to wasm with a real memory management
unit (from [unkernel](https://github.com/pithings/unkernel), built and
patched by [podos](https://github.com/PodUtils/podos)). Only the programs of
the guest are emulated.

## Status

**In work. There is no release and no public page.** The code of the
product moves into this repository now, with its history (`T-002`).
[TODO/PROGRESS.md](TODO/PROGRESS.md) has the state and the order of the
work.

## What works now

Seen in Chromium 161 on Linux servers, if a line does not say more. The
entries of the record have the details.

| Part | State |
| --- | --- |
| systemd | It boots with no failed unit. 13 groups of checks (sockets, timers, control groups, sandbox options, sessions, journal, containers, `apt`): 12 pass. `IOWeight=` does not work, because the kernel has no scheduler with weights. |
| Start | A new user gets a started machine with a new identity: 2.4 to 3.2 s to the prompt, without the time of the download. A cold boot takes about 5 s. |
| Disk | A compressed log in the storage of the browser. It is tested with a simulator, kills of the browser and replayed power cuts. |
| Memory | After 300 MB of work in the guest, the tab goes from 661 MiB back to 103 MiB within 60 s, with a pause of 0.4 s. |
| Snapshots | 270 random kills of the tab or the browser gave no damaged file system and no wrong state. |
| Network | The guest has a network card, DNS and TCP through a relay. No relay for the public exists (`T-011`). |
| Desktop | A first version shows the screen of the guest. It is not joined with the page (`T-013`). |

## How fast it is

The kernel is fast. Programs that compute are slow, because they are
emulated. Time against the same program native on the same PC (Windows
Server 2022, Xeon 8559C with 2 processors, Edge 159, median of 7 runs,
upstream kernel without our translator):

| Task | Times slower than native |
| --- | --- |
| CoreMark | 8.6 |
| SQLite (speedtest1) | 7.2 |
| gzip | 8.7 |
| sha256sum | 4.5 |

A new program starts in 0.06 ms, and the first import of `json`, `ssl` and
`asyncio` in Python takes 2.2 s. The tab needs 108 MiB at the prompt.

A translator that prepares the code of common programs makes CoreMark 2.1
times and a loop in `bash` 3 times faster in a test. It is not part of the
product (`T-012`). `docs/design.md` gives the upper limits.

## Limits

* A browser with JSPI is necessary: Chrome, Edge or Brave, version 137 or
  later. Firefox and Safari do not work. Edge with "enhanced security" for
  the site does not work.
* No laptop with 4 GB is measured. The numbers come from servers.
* The browser can delete the data of a site when the disk of the PC is full
  and the page has no permission to keep it. Save the machine to a file if
  it matters.
* No graphics acceleration is tested.

## Try it

There is no page to open before the first beta (`T-006`). A release will be
an archive of static files with a small server script: unpack, run, open
`http://localhost:8080/`.

## Build it

The build needs the code of `T-002` and the kernel and image of podos
(`T-004`). [docs/maintenance.md](docs/maintenance.md) gives the procedures.
The checks of the repository run now:

```sh
sh scripts/check.sh
```

## Report a fault

Open an [issue](https://github.com/PodUtils/bunix/issues). Write the browser
and its version, the system and its memory, what you did, and what you saw.
Do not put passwords or a saved machine into an issue. For a security fault,
read [SECURITY.md](SECURITY.md).

## Documents

* [AGENTS.md](AGENTS.md)
* [docs/design.md](docs/design.md)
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

# Status

The state of bunix on **26 December 2026**, when development paused after the
first beta. This page says what is, not what is planned. The order of the next
steps is in [TODO/PROGRESS.md](../TODO/PROGRESS.md), and how to work is in
[maintenance.md](maintenance.md).

## The release

| Item | Value |
| --- | --- |
| Name | 0.1.0 beta 1 |
| Address | <https://bunix.ajam.dev> |
| Content | The release r10 (build c9d795dae644, 25 December) and repairs: an interrupted addition or removal of programs is finished after **Continue** (the page waits for Linux's own repair first), and a full browser storage at the first setup is named |
| Commit of the release | 7662affc6235deebf4f81c20176505f6794a203c, published 26 December |
| Build of the release | f7a8fa04d914 (site of run 51938823421) |
| The version before | r10, build c9d795dae644. The store has it as the site of run 51741411077 |

`curl https://bunix.ajam.dev/site.json` names the build that is public. If it
gives c9d795dae644, the repairs are not public: publish the commit of the
release ([maintenance.md](maintenance.md), "A publication of the site"). The
version name "0.1.0 beta 1" is not in the code.

The goal of the project is a Linux in a browser that can replace dual boot and
WSL on a weak Windows laptop, and run real desktop programs (the owner,
2026-12-23). It has 14 parts. The next section gives the state of each.

## The 14 goals

"Live" is what a user of the beta has. "Unfinished" exists on a branch or in a
repository and is not public. "Not begun" has no code of the product.

| # | A person can | Live | Unfinished | Not begun |
| --- | --- | --- | --- | --- |
| 1 | use all of the PC: several processors, 8 to 16 GB | One processor. Memory of Linux chosen in setup, at most 3.5 GB | A kernel for 1 to 8 processors (podos). In a test, `make -j4` was 2.6 times as fast as `-j1`. A 64-bit kernel with 8 GB that the page cannot start | The page chooses by the PC |
| 2 | work with real desktop programs | Firefox, LibreOffice, file manager, editor, picture viewer, paint, media player. Setup installs and removes each in a test | Deeper use tests | Tests with VS Code, GIMP, VLC, Thunderbird, a video call as a person does them |
| 3 | have smooth graphics by the GPU | Nothing. Mesa draws in software, WebGL also | The SDK of upstream has GPU parts, not used by bunix | GPU for GL, Vulkan and video |
| 4 | use Linux programs in windows of their own | Nothing. One desktop in one tab | Program windows, early (`wip/program-windows`) | Installed app with shortcuts |
| 5 | share files both ways | Text clipboard. Files dropped on the desktop. Save the machine to a file | A copy in a folder of the PC (`wip/folder-copy`). `app/src/pc-fs.ts` is in the tree and nothing calls it | Clipboard with pictures and files, "open with" |
| 6 | develop | `apt`, git. `bunix-share` for ssh and a web server through a relay (not tested again for the beta) | | A localhost server that Windows opens with no relay, VS Code against the Linux |
| 7 | run containers | Podman is a choice of setup. The tests of the image in podos run Podman and Docker | Docker as a choice | Tests of containers on the page as a person does them |
| 8 | have several Linuxes, import and export | Several machines of Debian, saved files, setup files | "Use my own Linux" (import of a tar or a container image): in the code, switched off (`ways` in `features/catalog.json`; `wip/own-linux`). Images of Ubuntu, Arch and Alpine pass their checks in podos. An upgrade to a new Linux (`wip/upgrade`) | A choice of system on the site |
| 9 | run programs made for x86-64 | Nothing | A trial with Box64 in the guest | Product decision |
| 10 | trust it: no lost work, restore points, backup, clear words | Disk that survives crashes, saved files. The faults below | See the faults | Restore points, a test of 8 hours of use |
| 11 | start it in 1 to 2 s | Later visits 1 to 1.5 s. A start from the disk 3.3 to 5.3 s | | A first visit after a restart of the PC, measured |
| 12 | work without a network, install it, use keys and a screen reader, use their language | Starts without internet after the whole system is there. Install as an app. Screen reader inside the desktop (Orca) as a choice. Language and keyboard of Linux programs | | The page in other languages. A check of the page with a screen reader and an accessibility tool |
| 13 | use devices | Sound out. Full screen of the desktop. Pen and touch | All keys to Linux in full screen (`wip/full-screen-keys`) | Microphone, camera, printer, USB, serial, gamepad, several monitors |
| 14 | understand it at once | Setup with one main button, plain words for faults | Help and download words (`wip/help-pages`). Three small faults after setup (below) | A test with a person who does not know it |

## Open faults

By weight. "Files safe" means that no test saw a file of the user change or go
away. Numbers are from servers, not from a laptop.

### Open programs can be lost

These are the largest known faults. Files are safe.

1. **A tab that closes, or a browser or PC that ends hard, in the first seconds
   after Linux came back.** With a drive slowed to 5 MB/s, 40 of 40 closes about
   2 s after the return lost the programs; on a quick PC 0 of 8. Cause: after a
   return Linux writes to the disk, the older saved memory then does not fit the
   disk, and the new save is still being written. The repair is to keep one complete
   pair of disk and memory until the next one is whole. `wip/memory` has work
   on it; the fault is still open (`mem/`, `disk/`).
2. **A tab that closes during the first save on a slow PC.** The same root.
3. **A save that Linux refuses right after "Stay" in the question of the
   browser.** Then 15 s pass with no save. A repair is on `wip/save-after-stay`;
   its review is open (below).

### Wrong behaviour

4. **A paste of several lines before the prompt** of a slow login runs the
   first line before Enter. The fault is older than r10. A repair is on
   `wip/terminal-login`; it waits for a review.
5. **A change of the relay while Linux runs:** waiting frames for the old relay
   go out through the new one (20 of 20 in a test; after a restart 0 of 20). A
   repair is on `wip/relay-change`.
6. **Letters typed while Linux is saved** just after the desktop came back can
   come two times (1 of 144 lines). Once a test lost some letters. The cause is
   not known.
7. **Stray characters** such as `R;80R` in the first line at a slow login: the
   answer of the terminal to a cursor question comes late.
8. **A Linux from an earlier version** keeps its old desktop layer. Repairs of
   the desktop never reach it.
9. **A removal that r10 cut** (before the beta): after **Continue**, packages
   that were queued for removal before can stay queued, and a part of the
   program can stay. `apt` works. The page says that some parts stayed; their
   names are in the log of the page. `README.md` gives the way by hand for a
   Linux in which r10 said that the removal was finished.

### Smaller

10. After "Open Linux", a person who chose a desktop gets the terminal.
11. The notice "Your Linux is restarting" stays after the restart, until it is
    closed. "Program changes finished" does not name the program.
12. A wallpaper rectangle can stay around the welcome note after a resize; with
    large text on a screen 320 wide its button is off the screen
    (`wip/desktop-details`).
13. The host refuses about 1000 requests in 10 s from one address (HTTP 429).
    Many PCs behind one address can meet this (not tried).
14. The workflow `night.yml` is red: `app/test/plant.ts` copies the sources
    without `features/`, so its build fails and no planted fault is tried.

### From the record of 23 December

`T-037` to `T-041` and `T-045` came from a review of the code before the
product had its present form. Their states in [TODO/INDEX.md](../TODO/INDEX.md)
were not checked again at the pause. Read the code before you work on one.

## Tried and not taken

Do not try these again without a new reason.

| What | Why not | Numbers |
| --- | --- | --- |
| "next-join": folders of the PC, folder copies and a hold of the first writes, in one change | The first visit became about 20 % slower. It was taken out again (`main` commit e671e42b) | First answer 25.6 against 21.3 s; setup download 50.8 against 40.3 MB. r10's own source built the same way: +1.7 % |
| Hold the first writes after a return until a save is whole | A program that writes and syncs stands still after each return. The code is there, switched off (`RETURN_WAITS`, branch `try/r12`) | Median 2.5 s, up to 3.4 s; r10 0.25 s. It did close the loss: 0 of 40 against 40 of 40 |
| A limit for the save at a close from the time of the last save (`try/r10-qbs`) | No gain | 17 of 20 lost with it, 16 of 20 without |
| Memory given back while Linux rests (half of `try/r10-first-cases`) | No gain | 280 against 277 MiB |
| gVisor without a hypervisor as the base ("gvx") | A program starts too slowly | 100 ms against 1 ms |
| User-Mode Linux as the base | Needs a Linux host | |
| A browser of our own, or Electron | No speed gain, more memory | Table in [design.md](design.md) |
| The renderer of OpenGL loaded at each start of the desktop | Too costly for programs that most people do not use. X has a small driver instead | +135 MB, +1.5 s |
| A desktop added later as a second Linux | A package in the same Linux copies no file of the user | |
| Purge in the page's repair of an interrupted removal | It deleted files that the user had not given up | |
| A page offer to repair Linuxes that r10 left broken | Three faults in review. The way by hand stays in `README.md` | |
| The BFQ disk scheduler for `IOWeight=` | The weight has no effect with it either | |

## Unfinished work

Paused work is on GitHub as `wip/NAME`. None of it has a verdict to land. These
branches are never cleaned away. Some have notes of their worker (`NOTES.md`,
or `mem/REPORT.md`). The notes can name test machines and scripts that are not
in this repository.

| Branch | Commit | What | State |
| --- | --- | --- | --- |
| `wip/desktop-later` | 731c071b | Add, renew and remove a desktop later | Below |
| `wip/memory` | ca09ed8c | Saved memory | Below |
| `wip/terminal-login` | 7cea8d7b | Paste and stray characters at a slow login | Below |
| `wip/save-after-stay` | a844b515 | Save again after "Stay" | Below |
| `wip/relay-change` | eb25516d | A change of the relay | Below |
| `wip/firefox-start` | f7b0aca8 | Measurements and tools for the first start of Firefox | Below |
| `wip/folder-copy` | f1d174a9 | Open a copy in a folder of the PC (one commit) | Its test is red on `main` and green with it. Cost measured once. Review open |
| `wip/setup-cache` | 12c08a07 | Free unused image parts during setup | Review open |
| `wip/desktop-details` | fc9695aa | Welcome note, wallpaper, defaults of Firefox | Review did not pass it |
| `wip/help-pages` | 46ed7b47 | Help and download words, a guide without network | Not reviewed to the end |
| `wip/own-linux` | ad270da0 | "Use my own Linux", switched off | 2 of 4 registry tests fail. Do not land |
| `wip/full-screen-keys` | a0254411 | All keys to Linux in full screen, Pinyin input | Three cases in Edge run out of time |
| `wip/layers` | ce259d36 | Layers of programs | Not reviewed |
| `wip/upgrade` | e21bd788 | Upgrade to a new Linux | A test lost files. Do not land |
| `wip/program-windows` | 0469763e | Programs in windows of their own | Early |
| `wip/companion-design` | 54f7350a | Text only: a helper program for Windows, third design | Not judged |

Some older `try/` branches have no `wip/` copy:
`try/memory-review-260221` (b5072a6b, review tests of the disk checkpoint),
`try/page` (26f3d68a, a shell check after a background wake),
`try/desktop-review` (5ffd20a4, review tests of the welcome note), and the
evidence for the table "Tried and not taken": `try/r12`, `try/r10-qbs`,
`try/r10-first-cases`.

### wip/desktop-later: add a desktop later

* Proven: the four review findings of the first candidate were repaired, and 28
  browser cases passed on the build before the last merge. On the last build
  4 cases passed. Types, 1028 unit tests and `check.sh all` passed at 203c990a.
* Red or open: no landing verdict. No time or memory measurement. It has the
  repair of 03a40ea4, not the last repair of the commit of the release.
* Next: merge the commit of the release. Build, then run
  `node app/test/repair-ownership.ts`, `node app/test/repair-add-cut.ts add-cut`,
  `node app/test/cut-change.ts`, `node app/test/desktop-findings.ts` and
  `node app/test/desktop-later.ts` with `OUT` and `OLD_SITE` set. Then a fresh
  review. It supersedes `try/next-pkg` and `try/setup-desk`.

### wip/memory: saved memory

* Proven: a metadata read that is wrong one time no longer loses a good save
  (test red before, green after; Chromium and Edge). 280 memory tests passed.
* Red or open: the loss of open programs after a return is not repaired. A cut
  after a flushed change starts Linux from the disk and loses the programs. The
  public disk checkpoint part retries without a wait on a full drive: hold it.
* Next: the branch stands on next-join, which was taken out. Take its commits
  as single parts onto `main`. Start with `mem/test/snapshot-read.test.ts`.
  For the root cure, the test is `node mem/test/return-close.ts reload sealed`:
  both the file and the program must survive, and no confirmed byte may go back.

### wip/terminal-login: paste and stray characters

* Proven at 7cea8d7b: a paste of several lines waits for Enter during a slow
  login and after a return (Chromium and Edge). Stock shell, resize and cursor
  answers passed. 394 unit tests passed. Five paired timings were within 10 %.
* Red or open: nothing known. No independent review of this commit.
* Next: an independent review. Run
  `node app/test/prompt-profile.ts status delay reader`,
  `node app/test/typing.ts coldpaste resumepaste` and the type check. Then
  land, and change the two limits about pasting and `R;80R` in `README.md`.

### wip/save-after-stay: save again after "Stay"

* Proven: after a refused save the page saves again at the first quiet pause.
  In one pair of runs each version kept the programs in 24 of 24 page changes.
* Red or open: review 3 is open. In another run of the candidate, 21 of 24 page
  changes kept the programs. The review also saw an old park answer end the
  short pause early.
* Next: 4 runs of 24 with each version, in turns, with
  `node app/test/e2e.ts leave`. If it is not worse than the public version,
  land it and name the limit. It replaces `try/r10-stay`.

### wip/relay-change: a change of the relay

* Proven: a changed relay is used from the next start or return of Linux. In 20
  restarts no old frame of 2580 reached the new relay. The packed page test
  passed in Chromium and Edge.
* Red or open: `node net/bench/relay-return-stream.ts streams --require-end`
  fails: an old connection after a return ends only by its own time limit. r10
  does the same. The change of the first visit is not measured.
* Next: measure the first visit against the public version (limit 5 %), run the
  product check on a machine with internet, then review.

### wip/firefox-start: the first start of Firefox

* Proven: medians on the test server, stock: toolbar 76.6 s at one full
  processor, 80.4 s at half a processor, 3 visits each. The product is as
  before.
* Red or open: the goal (one third faster) is not reached. One pair at another
  setting gave 67.6 s without and 59.8 s with a pack of 3.8 MB, which cannot
  decide it. A test with a kept start cache of Firefox did not finish.
* Next: find why more processor hardly helps. Trace one slow and one quick
  start (`aot/test/firefox-start.mjs`, `aot/test/firefox-compare.py`). Then
  six matched pairs.

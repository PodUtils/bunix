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
| Content | The release r10 (build c9d795dae644, 25 December) and a repair (commit 03a40ea4): an interrupted removal of programs is finished after **Continue**, and a full browser storage at the first setup is named |
| Build | See below |
| The version before | r10, build c9d795dae644. The store has it as the site of run 51741411077 |

`curl https://bunix.ajam.dev/site.json` names the build that is public.
This page was written while the publication ran, and the site still gave
c9d795dae644 then. If it still does, the repair is not public: publish it
([maintenance.md](maintenance.md), "A publication of the site"). The version name "0.1.0 beta 1" is not in the code.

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
| 4 | use Linux programs in windows of their own | Nothing. One desktop in one tab | Program windows: two programs with a false desktop. Review said not ready. The branch is not in this repository | Installed app with shortcuts |
| 5 | share files both ways | Text clipboard. Files dropped on the desktop. Save the machine to a file | A copy in a folder of the PC (branch `try/page`, with next-join). `app/src/pc-fs.ts` is in the tree and nothing calls it | Clipboard with pictures and files, "open with" |
| 6 | develop | `apt`, git. `bunix-share` for ssh and a web server through a relay (not tested again for the beta) | | A localhost server that Windows opens with no relay, VS Code against the Linux |
| 7 | run containers | Podman is a choice of setup. The tests of the image in podos run Podman and Docker | Docker as a choice | Tests of containers on the page as a person does them |
| 8 | have several Linuxes, import and export | Several machines of Debian, saved files, setup files | "Use my own Linux" (import of a tar or a container image): in the code, switched off (`ways` in `features/catalog.json`). Images of Ubuntu, Arch and Alpine pass their checks in podos. An upgrade to a new Linux | A choice of system on the site |
| 9 | run programs made for x86-64 | Nothing | A trial with Box64 in the guest | Product decision |
| 10 | trust it: no lost work, restore points, backup, clear words | Disk that survives crashes, saved files. The faults below | See the faults | Restore points, a test of 8 hours of use |
| 11 | start it in 1 to 2 s | Later visits 1 to 1.5 s. A start from the disk 3.3 to 5.3 s | | A first visit after a restart of the PC, measured |
| 12 | work without a network, install it, use keys and a screen reader, use their language | Starts without internet after the whole system is there. Install as an app. Screen reader inside the desktop (Orca) as a choice. Language and keyboard of Linux programs | | The page in other languages. A check of the page with a screen reader and an accessibility tool |
| 13 | use devices | Sound out. Full screen of the desktop. Pen and touch | All keys to Linux in full screen (branch `try/immersive`) | Microphone, camera, printer, USB, serial, gamepad, several monitors |
| 14 | understand it at once | Setup with one main button, plain words for faults | Help and download words (branch `try/site`). Three small faults after setup (below) | A test with a person who does not know it |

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
   pair of disk and memory until the next one is whole. It is in work on the
   branch `try/memory` and is not reviewed (`mem/`, `disk/`).
2. **A tab that closes during the first save on a slow PC.** The same root.
3. **A save that Linux refuses right after "Stay" in the question of the
   browser.** Then 15 s pass with no save. A repair is on `try/r10-stay`
   (commit 7be67aa1); a later review saw 3 of 24 page changes cold-start on the
   candidate and did not pass it. Whether the public version does the same as
   often is not known.

### Wrong behaviour

4. **A paste of several lines before the prompt** of a slow login runs the
   first line before Enter. The fault is older than r10. A repair is on
   `try/prompt`; its review still saw the fault in one case.
5. **A change of the relay while Linux runs:** waiting frames for the old relay
   go out through the new one (20 of 20 in a test; after a restart 0 of 20). A
   first part of the repair, on the page, is on `try/net`.
6. **Letters typed while Linux is saved** just after the desktop came back can
   come two times (1 of 144 lines). Once a test lost some letters. The cause is
   not known.
7. **Stray characters** such as `R;80R` in the first line at a slow login: the
   answer of the terminal to a cursor question comes late.
8. **A Linux from an earlier version** keeps its old desktop layer. Repairs of
   the desktop never reach it.
9. **A removal that r10 cut** (before the beta): `README.md` gives the way by
   hand. After the repair, packages that were queued for removal before
   **Continue** can stay queued. `apt` works, and the page names them.

### Smaller

10. After "Open Linux", a person who chose a desktop gets the terminal.
11. The notice "Your Linux is restarting" stays after the restart, until it is
    closed. "Program changes finished" does not name the program.
12. A wallpaper rectangle can stay around the welcome note after a resize; with
    large text on a screen 320 wide its button is off the screen
    (`try/desktop-review`).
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

These branches are on GitHub. None is reviewed as ready. A clean-up of `try/`
branches must keep them ([AGENTS.md](../AGENTS.md), "Git").

| Branch | Commit | What | State |
| --- | --- | --- | --- |
| `try/setup-live-fix` | 03a40ea4 | The repair in the beta | In the beta |
| `try/next-pkg` | 46ad0d5a | Add a desktop to a Linux that has text only, and update an added desktop (package `bunix-desktop`) | Review did not pass it, see below |
| `try/setup-desk` | c03c020e | The same work, the tree for tests in Edge | Older |
| `try/memory` | dd0e4010 | Saved memory that survives a cut after a return | Not reviewed |
| `try/memory-review-260221` | b5072a6b | Disk checkpoint, with review tests | Not passed: a full drive with a bad read can retry without end |
| `try/r10-stay` | 7be67aa1 | Save again after a refused save | See fault 3 |
| `try/r12` | 779ace67 | next-join with the hold off | Superseded as one change. Take single parts |
| `try/page` | 26f3d68a | A shell check after a background wake | Not reviewed |
| `try/prompt` | 7cea8d7b | Hold a multiline paste | Review not passed |
| `try/net` | 27472876 | Relay change and restart notice | Not reviewed to the end |
| `try/immersive` | c278b114 | All keys to Linux in full screen | Some cases in Windows fail |
| `try/site` | 9ff16714 | Help and download words | Not reviewed |
| `try/desktop-review` | 5ffd20a4 | Review tests of the welcome note | Not passed |
| `selections`, `next-setup` | a4121762, 15cba276 | Old commits that `main` does not have | Look, then take or delete |

Other work was on a machine of the pause and was not pushed: program windows,
later repairs of the added desktop, the upgrade to a new Linux, "Use my own
Linux" repairs. Treat it as not there unless it appears in this repository.

### Add a desktop later (nearly ready)

`try/next-pkg` adds a desktop to a text-only Linux of r10 and keeps the files.
Its review found these, and repairs of them were begun and not pushed:

1. A removal of the desktop that is cut is never finished, and the page says
   that it is (5 of 5). About 560 MB stay.
2. After a way back to r10 and forward again, an added desktop has no button.
3. Remove and add again in one visit: no button until the next visit.
4. `README.md` says that a text-only Linux cannot get a desktop. Change it
   when this lands.

The beta changed the same files of setup (`app/src/setup/`), so expect to merge
by hand.

# app/: the page

A person opens the page, clicks one button, and has a real Linux with systemd
in the tab. This directory joins the parts: the memory (`mem/`), the disk
(`disk/`) and the network (`net/`) of this repository, and the kernel and the
images of `PodUtils/podos`.

## Build and serve

```sh
scripts/setup.sh           # from the root of the repository: the pinned inputs
export UNKERNEL_SRC=...    # a git checkout of upstream unkernel at the pin
export UNKERNEL_WASM=...   # unkernel.wasm of podos
export IMAGE=...           # an image of podos (.erofs) with its description (.json) beside it
export NODE_PATH_DIR=...   # node_modules
export CHROME=...          # a Chromium, for the golden machine
app/build.sh               # the site is in app/dist
node app/serve.ts          # http://localhost:8080/ (--mbit, --rtt: a slower line)
```

It needs Node 24, zig 0.16 and `patch`. `systems/README.md` says how a site
offers more than one system. The site is a directory of files, and any static
host can serve it on https:

| Path | What it is | Browsers keep it |
| --- | --- | --- |
| `index.html`, `sw.js`, `site.json`, `config.json`, `releases.json` | What the site has now | they ask each time |
| `p/BUILD/` | The scripts and styles of one build of the page | for ever |
| `c/HASH/` | Content: each part of a release under its SHA-256 | for ever |
| `c/HASH/release.json` | A release: its parts, and what they are for | for ever |

* A page needs `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` for shared memory. The file
  `_headers` has them for hosts that read it. For other hosts the service
  worker adds them, and the first visit then loads the page two times.
* Large files are cut in pieces of 1 MiB (`PIECE_KIB`). The release has a hash
  for each 256 KiB, and the page uses no byte before its hash is compared.
* `c/` only grows. A machine stays with the image that it was made with, so
  keep the old directories on the host (`deploy/` does this). `build.sh all`
  starts `c/` again: do not let it write into the directory of a public site.
* A golden machine that is not good (a unit failed in a copy) is not used by a
  later build. A system comes only with an image and a kernel; the build does
  not make these.
* `config.json` belongs to the owner of the site, and the build does not write
  over it. `relay` is one relay or a list, `hosts` has mirrors that a page can
  read, for example of the Debian archive, and `mirrors` has other addresses of
  `c/`.

## Files

| File | What it does |
| --- | --- |
| `src/main.ts` | The page: the checks, the machine of this tab, the start, the events |
| `src/session.ts`, `src/session-options.ts` | The life of a machine in a tab: start, new identity, sleep, restart, new release, end. No text and no DOM |
| `src/saver.ts` | The saves of a machine that runs, with the plan of `mem/src/plan.ts` |
| `src/machines.ts`, `src/record.ts` | The machines of this browser and their records; the changes of a record by one session |
| `src/claim.ts` | One tab has the machine; another one can ask for it |
| `src/release.ts`, `src/releases.ts`, `src/content.ts`, `src/parts.ts` | Releases, and the content of the site: load, compare, keep, collect |
| `src/guest-ops.ts` | The orders to the guest program of the image |
| `src/machine-options.ts` | What a machine gets from its release |
| `src/disks.ts`, `src/vm-worker.ts` | The worker of the kernel: the disk and the golden machine, as hooks of `mem/` |
| `src/golden.ts`, `src/golden-worker.ts`, `make-golden.ts` | The golden machine: how it is read, and how the build makes it |
| `src/setup/` | Setup: the pages (`wizard.ts`, `pages.ts`, `progress.ts`), the order of the steps (`run.ts`, `state.ts`), their work (`work.ts`, `guest.ts`, `load.ts`), later changes of programs (`change.ts`), and the setup file (`setup-file.ts`) |
| `src/home.ts`, `src/keep.ts` | The start page with all machines; the question to the browser to keep the files |
| `src/net-worker.ts` | The network's host side in its own worker |
| `src/checks.ts`, `src/probe.ts`, `src/browser.ts` | The checks, and the setting that repairs each problem |
| `src/files.ts`, `src/files-worker.ts`, `src/envelope.ts`, `src/image-store.ts`, `src/image-hash.ts`, `src/sha256.ts` | Save to a file, and open one as another machine; the form of the file, with the rules for later forms |
| `src/pc-fs.ts`, `src/pc-body.ts`, `src/pc-errors.ts` | A folder of the PC as a file system of the guest |
| `src/menu.ts`, `src/store.ts`, `src/ui.ts`, `src/status.ts`, `src/terminal.ts` | The actions of the user, the notes of the page, the views, the status line, the terminal |
| `src/desktop.ts` | The place for a desktop beside the terminal |
| `src/words.ts` | All text that a user sees |
| `src/sw.ts`, `src/update.ts` | The service worker, and a new version of the page |
| `systems.ts`, `pack.ts` | The systems of a build; puts the site together |

## How a start goes

1. The checks. A problem that stops Linux gives one sentence and the steps to
   repair it. A machine that is in the browser starts without a question.
2. **First visit**: setup makes the machine (`src/setup/`). It gets the first
   bytes of the image, which have all files of a boot, and starts Linux from
   them. Then it sets the names and the language, installs the programs that the
   user chose, and tests them. It saves the machine, closes it and opens it
   again. The rest of the image comes at the same time, after the programs. Each
   step is in the record of the machine, so a closed tab or a power cut costs
   one step at most. Tests can start a golden machine without setup
   (`App.first`): then its disk and its memory come from the network.
3. **Later visits**: the machine goes on from its saved memory if no disk was
   written after the save. `mem/` decides that (`mem/src/guard.ts`). Else it boots
   cold from the disk, and the log says why.
4. A quiet machine is saved some seconds after the last work, and then it
   stands still until something needs it: a key, an order of the page, a frame
   from the network. So its save stays good. A machine with a program of the
   user that must not stop goes on after each save. After a start the first
   half second of quiet counts, until Linux has stood still once: a save after
   which it went on is old with its next write.
5. While the page is hidden for 10 minutes and Linux is quiet, the machine
   sleeps: all its memory goes back to the PC.

## Rules

* A machine stays with its image, and with all that belongs to the image: the
  disks, the guest program, the command line. A new release gives it only the
  kernel, the runtime, and what is made for these and its image. That happens at
  a clean end of the guest, and the old release comes back if the new one does
  not reach a prompt.
* One tab has a machine. There are three locks (`src/claim.ts`,
  `src/machines.ts`): the machine, which another tab takes by force only when
  the user says so; its files, which nobody takes by force, so nobody opens a
  machine that is being deleted; and its record, for one short change at a
  time. A tab that stood still learns of its loss later than it goes on, so it
  asks who has the lock before each change and each deletion.
* No tab gives a machine away that it could not save, or takes one from a tab
  that does not answer. The user decides if the programs there can end.
* A golden machine is a source for the first start only. It goes through the
  same rule as a saved machine: kernel, memory, CPUs, image, disk and
  generation must agree.
* The wasm files do not come from the service worker, because V8 keeps
  compiled code only for files of the network stack. A copy in the Cache API
  is for a visit without a network after the HTTP cache dropped the file.
* A saved file has data only, and it makes another machine (`SECURITY.md`,
  "Files with a saved Linux"). It changes nothing that is in the browser. The
  scripts, the kernel and the command line come from the releases that the site
  names in `site.json` and `releases.json`.
* No byte of a part is used before its hash was compared, except a script of
  the runtime when the drive is too full to keep it: then the browser takes it
  from the site itself.
* The page runs only files of the site (Content-Security-Policy in
  `page/index.html`). No inline script, no `eval()`.
* A page never works with the files of another build. The service worker is
  installed only when all files are of its build. It keeps the last two older
  builds, for tabs that are open, and so does the host (`deploy/`).

## Places for other parts

* **Desktop**: `DESKTOP=directory` at the build. The directory has
  `desktop.json` (`{ "module": "main.js", "memoryMiB": 1024 }`); the module
  exports a `DesktopPart` (`src/desktop.ts`). Without it, the page shows no
  button for it.
* **Translated code**: `PACKS=directory` at the build, with wasm files, or with
  a directory of them for each system. The page loads them after the start. A
  pack for another kernel ends the build, and the page leaves it out.

## Tests

```sh
node --test app/test/unit/*.test.ts       # no browser
app/build.sh tests                        # scripts that only the tests use
export OUT=app/dist WORK=app/.work TEST_WORK=/a/real/disk DEBS=/a/directory
node app/test/e2e.ts [CASE...]            # first tabs refuse park job resume power broken
node app/test/sessions.ts [SECONDS] [SEED]  # random lives of a machine in several tabs, no browser
node app/test/again.ts [WAY...]           # later visits: reload tab window term kill
node app/test/files.ts [CASE...]          # saved files
node app/test/limits.ts [CASE...]         # edge headers pieces full memory update
node app/test/net.ts [CASE...]            # alone relay
node app/test/debs.ts                     # packages for the next line
node app/test/survive.ts close|tab|browser 20
node app/test/cold-close.ts [CASE...]     # start setup: the end of the page some seconds after a start from the disk
node app/test/copies.ts                   # 20 copies of one golden machine
node app/test/updates.ts [CASE...]        # tabs between missing config policy: new versions of the site
node app/test/sizes.ts [MBIT...]          # what a first visit downloads, and slow lines
node app/test/plant.ts [NUMBER...]        # one known fault at a time: a test must find it
```

`TEST_WORK` must not be a tmpfs. `PLANT=lie` makes `survive.ts` expect data
that was never written: it must fail.

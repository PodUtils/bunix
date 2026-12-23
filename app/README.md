# app/: the page

A person opens the page, clicks one button, and has a Debian system with
systemd in the tab. This directory joins the parts: the memory (`mem/`),
the disk (`disk/`) and the network (`net/`) of this repository, and the kernel
(web/kernel) and the image (web/image) of `PodUtils/podos`.

## Build and serve

```sh
export UNKERNEL_SRC=...    # a git checkout of upstream unkernel at the pin
export UNKERNEL_WASM=...   # unkernel.wasm of podos, web/kernel/build.sh
export IMAGE=...           # web-arm64.erofs of podos, web/image/build.sh, with .cmdline and .id
export NODE_PATH_DIR=...   # node_modules with esbuild, @xterm/xterm, @xterm/addon-fit,
                           # @xterm/addon-serialize and playwright-core
export CHROME=...          # a Chromium, for the golden machine
app/build.sh           # the site is in app/dist
node app/serve.ts      # http://localhost:8080/
```

It needs Node 24, zig 0.16 and `patch`. The site is a directory of files, and
any static host can serve it on https:

* `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy:
  require-corp` are the headers that a page needs for shared memory. The file
  `_headers` has them for hosts that read it. For other hosts the service
  worker adds them, and the first visit then loads the page two times.
* Large files are cut in parts of 16 MiB (`PART_MIB`), because free hosts
  limit the size of a file. A host without ranges sends whole parts, each one
  time.
* The names in `p/`, `k/`, `i/`, `g/` and `d/` come from the content. Let
  browsers keep them for ever. Keep the old directories of `i/` on the host: a
  machine stays with the image that it was made with.
* `config.json` belongs to the owner of the site, and the build does not write
  over it:

```json
{ "relay": "wss://relay.example/", "mirrors": { "deb.debian.org": "https://mirror.example" } }
```

`relay` is one Wisp server or a list. `mirrors` sends plain HTTP of the guest
to a mirror that lets a page read it (CORS), with no relay.

## Files

| File | What it does |
| --- | --- |
| `src/main.ts` | The page: checks, the claim, the start, the events |
| `src/session.ts` | The life of a machine in a tab: start, new identity, save, sleep, restart. No text and no DOM |
| `src/disks.ts`, `src/vm-worker.ts` | The worker of the kernel: the writable disk and the golden machine, as hooks of `mem/` |
| `src/golden.ts`, `src/golden-worker.ts`, `make-golden.ts` | The golden machine: how it is read, and how the build makes it |
| `src/parts.ts` | Files in parts, and the `fetch()` of the image cache |
| `src/net-worker.ts`, `src/no-relay.ts` | The network's host side in its own worker |
| `src/checks.ts`, `src/probe.ts`, `src/browser.ts` | The checks, and the setting that repairs each problem |
| `src/claim.ts` | One tab has the machine; another one can take it |
| `src/menu.ts`, `src/store.ts` | The actions of the user, and the notes of the page |
| `src/envelope.ts` | The form of a saved file, with the rules for later forms |
| `src/files.ts`, `src/files-worker.ts`, `src/image-hash.ts`, `src/sha256.ts` | Save to a file, and open one as another machine |
| `src/releases.ts` | The releases that the site publishes, and which one a disk needs |
| `src/content.ts` | The parts of releases by their hash: from a mirror, the site or the kept copy |
| `src/desktop.ts` | The place for a desktop beside the terminal |
| `src/words.ts` | All text that a user sees |
| `src/sw.ts`, `src/update.ts` | The service worker, and a new version of the page |
| `pack.ts` | Puts the site together |

## How a start goes

1. The checks. A problem that stops Linux gives one sentence and the steps to
   repair it. A machine that is on the disk starts without a question.
2. **First visit**: the page gets the golden machine. Its disk goes to the
   storage of the browser, and its memory goes from the network straight into
   the memory of the new kernel. Then `web-snapshot new` gives it its own name,
   machine id and keys, and only then the user sees it. If the golden machine
   does not arrive or does not fit, the machine boots cold.
3. **Later visits**: the machine goes on from its saved memory if no disk was
   written after the save. `mem/` decides that (`src/guard.ts`). Else it
   boots cold from the disk.
4. While the page is hidden for 10 minutes and Linux is quiet, the machine
   sleeps: it is saved, and all its memory goes back to the PC. A quiet machine
   is also saved while it goes on, so a tab that ends without a word comes back
   with its programs, if nothing wrote to the disk after the save.

## Rules

* The machine stays with its image. The disk has the hash of the image in its
  superblock. A new image is for new machines.
* A golden machine is a source for the first start only. It goes through the
  same rule as a saved machine: kernel, memory, CPUs, image, disk and
  generation must agree.
* The wasm files do not come from the service worker, because V8 keeps
  compiled code only for files of the network stack. A copy in the Cache API
  is for a visit without a network after the HTTP cache dropped the file.
* A saved file has data only, and it makes another machine (`SECURITY.md`,
  "Files with a saved Linux"). The scripts, the kernel and the command line
  come from the releases that the site names in `site.json` and
  `releases.json`.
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
* **Translated code** (`aot/`): `PACKS=directory` at the build, with wasm
  files. The page compiles them as it compiles the kernel, so V8 keeps their
  code, and gives them to the SDK as its option `packs`. It needs the kernel
  and the SDK patch of `aot/`. A pack that does not arrive is left out.

## Tests

```sh
node --test app/test/unit/*.test.ts       # no browser
app/build.sh tests                        # scripts that only the tests use
export OUT=app/dist WORK=app/.work TEST_WORK=/a/real/disk DEBS=/a/directory
node app/test/debs.ts                     # packages for the next line
node app/test/survive.ts close|tab|browser 20
node app/test/e2e.ts [CASE...]            # first tabs job resume power broken
node app/test/files.ts [CASE...]          # open bad foreign cut: saved files
node app/test/updates.ts [CASE...]        # tabs between missing config policy: new versions of the site
node app/test/limits.ts [CASE...]         # edge headers ranges full memory update
node app/test/net.ts [CASE...]            # alone relay
node app/test/sizes.ts [MBIT...]          # what a first visit downloads, and slow lines
node $PODOS/web/test/system/run.mjs --host page ...  # the 13 system tests of podos in the page
```

`TEST_WORK` must not be a tmpfs. `PLANT=lie` makes `survive.ts` expect data
that was never written: it must fail.

# desktop/

The desktop of the guest on the page: the picture, the input, the clipboard,
files and sound. And the features that an image needs for it.

| Directory | What |
| --- | --- |
| `src/` | The page side (`part.ts`, `view.ts`, `panel.ts`, `agent.ts`) and the side in the kernel's worker (`hooks.ts`, `worker.ts`). `protocol.ts` has the messages between the two |
| `guest/` | The agent in the guest, one static C program without a library: clipboard, files, size, keyboard layout |
| `feature/` | The features for the setup: packages, files, and the hook that makes the caches |
| `lab/` | A test page: one machine and its desktop, nothing else |
| `test/` | The tests, and `desk.ts`, which drives the page as a person does |

## Build

```sh
app/build.sh sdk                         # the patched SDK, one time
OUT=DIR desktop/build.sh part            # the module for the page: DESKTOP=DIR/part app/build.sh page
OUT=DIR desktop/build.sh features        # the features, for the layer build of podos
OUT=DIR desktop/build.sh lab             # the test page
PODOS=... FEATURES=DIR/features desktop/feature/merged.sh BASE.erofs OUT.erofs desktop firefox
```

## Tests

`scripts/test.sh unit` runs `test/unit/`. The others need a browser and an image
with the features (`test/desk.ts` names the environment):

| Test | What it proves |
| --- | --- |
| `product.ts` | The real image, used as a person uses it: 17 checks |
| `restore.ts 20` | The desktop comes back in a new browser, 20 times, at other sizes |
| `start.ts 5` | What each start costs: time, instructions of the guest, memory |
| `firefox.ts 5` | Firefox with pages of the internet |
| `record.ts` | Counts the code that runs, for a pack (`aot/`) |
| `../app/test/desktop.ts` | The desktop in the page of the product |

## Rules

* The guest is not trusted. It cannot write the clipboard of the PC or save a
  file by itself, and each size that it names has a limit.
* What the user typed is never lost and never typed two times. `line.ts` keeps
  the order while a paste waits for its text or the machine gets a new worker.
* A system without a desktop loads nothing of this.
* A snapshot fits only the same devices. A new device changes `restoreAbi`
  (`app/pack.ts`).

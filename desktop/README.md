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

Run `node --test desktop/test/*.test.ts` from the repository
root after `app/build.sh sdk`. The browser tests need a kernel and an image
with the desktop installed. `test/desk.ts` lists the lab settings.

| Test | What it proves |
| --- | --- |
| `product.ts` | The menu, clipboard, files, sound, display size and recovery on the real image |
| `input.ts` | Checks the order of keys, clicks, touch, pen and wheel events when Linux is busy or a program hangs. The GTK exceptions are described below |
| `restore.ts 20` | Open the same editor in a new browser 20 times. Check its text, picture, size, clipboard and sound after each return |
| `restore.ts 20 kill` | Kill the browser process after each completed save and repeat the same checks |
| `start.ts 5` | What each start costs: time, instructions of the guest, memory |
| `sites.ts` | Firefox has a process for each web site, and what that costs. Below 1 GB it has not, and the page knows |
| `firefox.ts 5` | Firefox with pages of the internet |
| `record.ts` | Counts the code that runs, for a pack (`aot/`) |
| `../app/test/desktop.ts` | Start, reload, reopen, kill after a save, type during ten worker replacements, touch it with a finger and a pen, wake with a key and recover from an X crash |

`/etc/asound.conf` mixes the sound of all programs, because the card of the page takes one program at a time.

The programs describe their windows to a screen reader only after `web-desktop reader on` (the choice "Screen reader" of setup, with Orca and
eSpeak NG). It is off without that choice: the description costs the first program of a session about 0.45 s and a quarter more instructions.
Orca is in Linux and speaks through the sound of the page. A screen reader of the PC sees only the picture of the desktop.

For the product test, build the site with `DESKTOP` set to the built `part`
directory. Use a desktop image with its matching `.json` description. Set
`MEMORY_MIB` to at least the value in `desktop/desktop.json`. Point `OUT`
at the site, `CHROME` at Chromium or Edge, `NODE_PATH_DIR` at `node_modules`,
and `TEST_WORK` at a directory on disk. Run `node app/test/desktop.ts`.
Each case uses a fresh profile. The paste cases select a word, paste while
the old worker is gone, then type and save while the editor is stopped.
After the editor continues, the first saved file must contain the full text
in order. The long case uses an incremental X clipboard transfer. The drop
case checks both the file on disk and the name shown to the user.
The process-kill case covers work included in the completed save.

Build the guest agent and page from the same revision: both speak the same
agent protocol, and refuse another one. An acknowledgement of a paste is
another one than that of ordinary input. For the main three
mouse buttons, the agent observes the press and release in XInput 2 when the X
server offers raw events. It then asks the X client that got the click, or
the active one after a touch or a paste, for `_NET_WM_PING`, if the client
advertises that protocol, and waits for the last property of an incremental
paste. Clients without it have the X server and window-manager acknowledgement
only. There is no limit of time for the answer: a letter that goes out too
early lands in the wrong place. A program that hangs holds back nothing else:
a button pressed on another window, or a key with Alt or Super, goes on
without it, after 3 seconds if a letter still waits for it (`#wayOut()` in
`src/line.ts`, `paste_escape()` in `guest/paste.c`).

The agent owns the selection of the middle button when no program has it. The
editor asks for that text in the middle of each click, and takes keys while it
waits (`empty-selection` in `input.ts`). If a second program owns the
selection and is slow to reply, a letter can reach the old cursor position.
The same fault occurs when XTEST sends the click and key inside Linux.
Run `node app/test/desktop-first-input.ts selection` to compare both paths.

Programs use XInput 2. X names the pointer `web pointer`: GTK takes a pointer
with absolute places for a touch screen if its name does not say what it is,
and then a click waits, and a letter after it goes to the old place
(`pointer-is-a-mouse` and `click-then-type` in `input.ts`).

A finger and a pen are HID devices. The user cannot open `/dev/uhid`: the
service `web-desktop-hid` makes these two for the agent, and no others
(`guest/hid.c`), each one when the user first has it. Until X reads it, the
browser makes clicks of the first touch. More than one finger needs a kernel
with `CONFIG_HID_MULTITOUCH`. The wheel goes in steps of 1/120 click; a kernel
without the podos patch for `kwinput` gets whole clicks, and none to the side.
On the released GTK 3 desktop, the first wheel turn after the pointer enters
a window can have no effect. XInput reports both wheel turns. The GTK event
handler receives a scroll distance of zero for the first turn and one for the
second. Run `node app/test/desktop-first-input.ts wheel` to compare them.

GLX and DRI are on. Without a GPU of the page Mesa draws in software. The start
of the desktop pays about 100 million instructions of the guest for them.

For functional tests on Linux without a systemd user manager, set
`DESK_NO_SCOPE=1` and set `NODE_PATH_DIR` to the directory that contains
`playwright-core`. The browser still uses a profile on disk and supports
a forced stop. Memory measurements and memory limits need a systemd scope.

## Rules

* The guest is not trusted. It cannot write the clipboard of the PC or save a
  file by itself, and each size that it names has a limit.
* What the user typed is never lost and never typed two times. `line.ts` keeps
  the order while a paste waits for its text or the machine gets a new worker.
* A system without a desktop loads nothing of this.
* A snapshot fits only the same devices. A new device changes `restoreAbi`
  (`app/pack.ts`).

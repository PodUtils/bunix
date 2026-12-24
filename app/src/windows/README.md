# Programs of Linux in windows of their own

A program of Linux gets a browser window of its own on the PC, with its title and its icon. It can also go into the Start menu. All windows
show one machine. "More", then "Open a program in its own window", has the list. The start menu of the desktop has "Open in its own window".

## How it works

Each of these programs has a **display** of its own in Linux: an output of the virtio-gpu device, which X sees as one more monitor
(`sdk/patches/0005`, `desktop/guest/displays.c`). The program fills this monitor, and the browser window shows it. So:

* Linux does no more work for the picture than on the desktop. X draws, and the page reads the pixels from shared memory.
* No window covers another one.
* Menus and tooltips stay inside the browser window, because programs keep them on their monitor.

| Part | Where |
| --- | --- |
| The windows of X, their displays, the start of programs | `desktop/guest/windows.c`, `window-tell.c`, `window-size.c`, `displays.c`, `apps.c`: parts of the desktop's agent. The comment in `windows.c` has all orders and answers |
| The pictures of one display, from the kernel's worker to one window | `desktop/src/outlet.ts` |
| One display in one element: it draws, and takes keys, pointer, touch and clipboard | `desktop/src/pane.ts`. The desktop itself is a pane too |
| The list of windows and programs, for the page | `desktop/src/programs.ts`, `surfaces.ts` |
| The module that a browser window loads | `desktop/src/mount.ts`, the file `pane.js` of the desktop part. So the two ends always have the same version |
| Who shows what, how a window finds its machine, the Start menu | this directory |

`owner.ts` makes one `WindowHost` for each session (`product.ts`, called in `main.ts`). It lives as long as the session. A sleep of the machine
or a new worker changes nothing: the window keeps the last picture, and a key wakes Linux.

All input goes through the one line of the desktop (`desktop/src/line.ts`), also that of other windows. So a key after a change of the
window goes to the program that the user has before them.

## A window finds its machine

1. A window that the page opened asks its opener. It gets the pictures in shared memory.
2. Another one (from the Start menu, or after a reload without its opener) asks the service worker (`relay.ts`). That looks for the page that
   holds the lock of the machine, and passes one port on. A window in another process of the browser cannot share memory. It gets the pixels of
   what changed.
3. If no page has the machine, the window starts the usual page inside of itself, without a place on the screen (`entry.ts`). When the page with the
   machine closes, one of the open windows does the same.

The address is `w/MACHINE/PROGRAM/`. After the start it has `#s=WINDOW&i=MARK`: a reload shows the same document, and never another one. The
service worker makes the page, the manifest and the icons for these addresses, so the host needs no file for them.

The page inside of a window has no place on the screen. When the user opens the usual page, that one takes the machine without a question, and the
windows go on with it.

## What the user can do

| Action | What happens |
| --- | --- |
| Close a popup opened by the machine page | The page asks its program to close. If it stays open, the page shows a button to return to it |
| Close a separate viewer, or lose its connection | The program stays on the Linux desktop. Use “Close the program” in the viewer controls to ask it to close |
| Load the window again | The same document. The program does not notice it |
| Ctrl+Alt+End in the window | Its controls: back, move the program to the desktop, close it, add it to the Start menu |
| A question or a note of the desktop (a copy, a file) | It comes to the window that the user has before them |
| Close the program in Linux | Its browser window closes too |
| A second window or a large dialog of the program | It gets a window of its own when the browser allows one, soon after a key or a click. Else the window shows a button |

## Limits

* Seven displays: the desktop and six programs. The driver of X takes no more (`drmmode_display.c` of xserver 21.1: `possible_crtcs ... & 0x7f`).
  If the displays are full, the page shows the Linux desktop and the window explains where the program opened. Retry attaches to that same program.
* All displays together have at most 8192 x 8192 pixels (virtio-gpu).
* A browser opens a window only in a click or a key press of the user, and one for each.
* A menu cannot leave its browser window. The browser has no window without a frame that a page can put at a place.
* The shortcut goes into the Start menu by the browser's own question. A page cannot do it alone.

## Tests

`node --test app/test/unit/windows*.test.ts desktop/test/unit/programs.test.ts desktop/test/unit/gpu.test.ts`: no browser.
`node desktop/test/displays.ts CASE`: the lab, with `work` (instructions of Linux for a key) and `delay`.
`node app/test/windows.ts [CASE...]`: the real page with the real Linux. The site must have a desktop (`desktop/README.md`).

## Measurements

Use `node desktop/test/displays.ts work` to count guest instructions for each key.
Set `COPY` to the absolute guest path of the Composite sampler to include the copy in the same run.
Build the sampler from `desktop/test/unit/fixtures/composite/capture.c` and `desktop/guest/x11.c` with the guest headers.
The test starts an empty editor. Each route takes three samples of 40 keys.
A clean-machine comparison for these sources is pending.

## Firefox and Writer

Run `node app/test/windows.ts two two-file` on a desktop image with Firefox ESR and the office feature.
Each case starts a fresh Linux machine. Firefox and Writer share the files in its home directory.

- `two` copies text in each direction and checks the saved Writer document. It closes Firefox and checks that Writer can still edit.
- `two-file` downloads a letter in Firefox, edits it in Writer and prints the saved letter to a PDF in Firefox. It reads the PDF with `pdftotext` from the office feature.

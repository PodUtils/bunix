# Third-party parts

`bunix` is 0BSD ([LICENSE](LICENSE)). These parts come from other projects
and keep their licences.

## In this repository

| Part | Where | Licence | Source |
| --- | --- | --- | --- |
| Patches for the JavaScript SDK of unkernel | sdk/patches/ | MIT, as the files that they change | <https://github.com/pithings/unkernel>, `js/`, at the commit of "Source of the binary files" |
| Logos of Debian, Ubuntu, Arch Linux and Alpine Linux, in one colour | design/src/logos.ts | CC0-1.0 for the files. Each logo is a trademark of its project; bunix uses it only to name the system of a machine | <https://github.com/simple-icons/simple-icons>, commit 8bfa5320cbdd23ae5160ec5bb74e8464d1f48480 |
| Pictures of Debian in the terminal | design/shots/shot-debian-*.webp | cut from a run of bunix itself; the text on them is from Debian and from Midnight Commander (GPL-3.0-or-later) | the browser case `pictures` of app/test/setup.ts |
| Desktop and terminal photographs, window geometry and the generated relief | design/scene/photos/, design/shots/relief/ | Captures of the displayed systems and programs. Their names, marks, interface artwork and text retain their respective rights. The bunix-authored balcony illustration and arrangement use 0BSD | Real system captures and design/scene/garden.svg. See design/README.md for preparation |
| Familjen Grotesk, Latin, variable | design/fonts/familjen.woff2 | OFL-1.1, design/fonts/OFL.txt | npm `@fontsource-variable/familjen-grotesk` 5.3.1 |
| Atkinson Hyperlegible Next, Latin, variable | design/fonts/atkinson.woff2 | OFL-1.1, design/fonts/OFL.txt | npm `@fontsource-variable/atkinson-hyperlegible-next` 5.3.1 |
| Patch for the network script of the guest | net/patches/ | GPL-2.0-or-later, as the file that it changes | the same, `guest/base/` |

## In the page of a release

| Part | Licence | Source |
| --- | --- | --- |
| The JavaScript SDK of unkernel | MIT, Copyright (c) 2026 Pooya Parsa | <https://github.com/pithings/unkernel> |
| xterm.js and its add-ons `fit` and `serialize` | MIT | <https://github.com/xtermjs/xterm.js> |

| wland, only in the test page of the desktop | MPL-2.0 AND MIT | <https://github.com/pithings/wland> |

The build keeps the licence comments of these files in the scripts.

## Binary files of a release or a site

| File | What it holds | Licences |
| --- | --- | --- |
| `unkernel.wasm` | Linux 7.3 with the patches of unkernel and podos; the emulator `kwemu` and the tools of unkernel; BusyBox | GPL-2.0-only (Linux, BusyBox), GPL-2.0-or-later (unkernel) |
| The image, and the started machine that is made from it | Debian 13 packages, each with its own licence in `/usr/share/doc/PACKAGE/copyright` in the image | the licences of the packages |
| Packs | Machine code of programs of the image, translated to wasm | the licence of each program |
| The layers of programs (`debian-*.erofs`) | Debian 13 packages, each with its own licence in `/usr/share/doc/PACKAGE/copyright` in the layer; our own files of `desktop/`; and the look of the desktop, see below | the licences of the packages, 0BSD for ours |

### The look of the desktop

It lies in the layer `debian-desktop.erofs`, in `/usr/share/bunix/look`,
`/usr/share/icons/bunix-*` and `/usr/share/fonts/truetype/bunix`. The build
makes it from these sources (`desktop/feature/look/build/inside.sh` has the
commits), cuts the pictures to size, and gives folders and file types our
colours.

| Part | Licence | Source |
| --- | --- | --- |
| Papirus: folders, file types, one set of program icons | GPL-3.0 | <https://github.com/PapirusDevelopmentTeam/papirus-icon-theme>, commit e37bfc31 |
| Lucide: the signs of the bar, the menu and Settings | ISC, Copyright (c) 2026 Lucide Icons and Contributors | <https://github.com/lucide-icons/lucide>, commit 92e9f319 |
| Tela circle: the round program icons that are chosen first | The project had GPL-3.0 (`COPYING`), and took the file away later. The commit that we use has no licence text. It names Tela and Numix Circle as its sources | <https://github.com/vinceliuice/Tela-circle-icon-theme>, commit ee3cf47b |
| Numix Circle: a set of program icons | GPL-3.0 | <https://github.com/numixproject/numix-icon-theme-circle>, commit 6d4a4aad |
| Fluent: a set of program icons | GPL-3.0 | <https://github.com/vinceliuice/Fluent-icon-theme>, commit c8a244f5 |
| Icons of Firefox and LibreOffice | as their Debian packages. The names and logos are trademarks of Mozilla and The Document Foundation | packages `firefox-esr` and `libreoffice-common` |
| Atkinson Hyperlegible Next, in two weights | OFL-1.1, `OFL.txt` beside the fonts | <https://github.com/google/fonts>, commit afbb27a8 |
| JetBrains Mono | OFL-1.1, `JetBrainsMono.copyright` beside the fonts | Debian package `fonts-jetbrains-mono` |

## Source of the binary files

Each release names these items in its build record, so that a person can get
the exact source and build the same files again:

* the commit of `pithings/unkernel` (0f20c0710b13033d052ebf693d8bf69aa5c400b8
  now), which names the Linux release and has the patches of upstream;
* the commit of `PodUtils/podos` with its patches for Linux, for unkernel
  and for `kwemu`, the kernel configuration and the recipe of the image;
* the date of the Debian snapshot (<https://snapshot.debian.org>), and the
  list of all packages with their versions. The snapshot keeps the source
  package of each one.

A release also attaches the source archives of unkernel, of its Linux and
of podos at these commits, beside the binary files.

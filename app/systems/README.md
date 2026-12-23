# app/systems: what the page starts

Each directory is one system. The build puts them in the release, and the
page shows a list when there is more than one. The page itself knows no path,
no unit, no user and no device of a guest: it calls the one program that the
description of the image names (`agent` in `NAME.kwroot.json`, see
`src/guest-ops.ts`).

| File | What it is |
| --- | --- |
| `system.json` | Title, family, sizes and abilities. `image` and `kernel` are paths (or the variables `IMAGE_ID`, `IMAGE`, `KERNEL_ID`, `UNKERNEL_WASM`) |
| `build/after.sh` | Not needed. For the golden machine: runs after the operation `template`. If it fails, the build throws this machine away and makes another one |
| `build/copy.sh` | Not needed. Runs in a copy of the golden machine that is up. If it fails, the build throws the golden machine away |
| `build/cached.sh`, `build/warm.sh` | Not needed. For the golden machine: print the pages of files that a start read (`FILE FIRST COUNT`), and load such a list from the input into the page cache |

A selection is some features that the build of podos has installed together:
read-only layers between the image and the changes. `LAYERS/ID/` of a build has
them, one `SELECTION.json` for each. The release lists them (`selections`), and
setup takes the largest one whose features are all chosen; the package manager
installs the rest. A machine keeps the image and the layers that it was made
with for ever: they are in its own release, in the superblock of its disk and in
a saved file.

The command line, the processor, the disks, the guest program and the
SHA-256 of the image come from `NAME.kwroot.json` next to the image. The host
attaches the disks `base` and `changes` in this order, and the guest finds
them by their labels.

A system whose guest program has no `identity` or no `template` gets no
golden machine and boots cold. A system without the ability `save` always
boots from its disk.

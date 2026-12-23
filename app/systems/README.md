# app/systems: what the page starts

Each directory is one system. The build puts them in the release, and the
page shows a list when there is more than one. The page itself knows no path,
no unit, no user and no device of a guest: it calls the one program that the
description of the image names (`agent` in `NAME.kwroot.json`, see
`src/guest-ops.ts`).

| File | What it is |
| --- | --- |
| `system.json` | Title, family, sizes and abilities. `image` and `kernel` are paths (or the variables `IMAGE_ID`, `IMAGE`, `KERNEL_ID`, `UNKERNEL_WASM`) |
| `features.json` | Not needed. What setup can offer with the system: the packages of each feature, what it needs, and a command that tests it |
| `tried.json` | Written by `make-features.ts`: the features that a browser has installed and tested with this very image, and their sizes. Setup offers only these. After a change of the image or of a feature, run it again |
| `build/after.sh` | Not needed. For the golden machine: runs after the operation `template`. If it fails, the build throws this machine away and makes another one |
| `build/copy.sh` | Not needed. Runs in a copy of the golden machine that is up. If it fails, the build throws the golden machine away |
| `build/cached.sh`, `build/warm.sh` | Not needed. For the golden machine: print the pages of files that a start read (`FILE FIRST COUNT`), and load such a list from the input into the page cache |

The command line, the processor, the disks, the guest program and the
SHA-256 of the image come from `NAME.kwroot.json` next to the image. The host
attaches the disks `base` and `changes` in this order, and the guest finds
them by their labels.

A system whose guest program has no `identity` or no `template` gets no
golden machine and boots cold. A system without the ability `save` always
boots from its disk.

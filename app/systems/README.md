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

## Release layers

Set `LAYERS` to the directory with one subdirectory per system. Put the
`podos-selection-1` descriptions and their EROFS files in that subdirectory.
A selection lists the features built together and the disks in mount order.
Use `parts` in a feature definition when its build names differ from its
setup name. For example, the browser feature uses the Firefox part.

Build the trial site with `FEATURES=all`. Run `make-features.ts` on that
site. Build the release again without `FEATURES=all`. The build checks the
image, the feature definitions and the ordered layer hashes against
`tried.json`. A trial on a different set of disks cannot enable a selection.
A kernel takes at most 16 block devices. The base image and data disk leave
room for 14 layers.

## Golden machines for selections

Run `sh app/build.sh all` with the release inputs and `LAYERS`. For each
published selection, the build starts a fresh guest at the default RAM size
for those programs. It runs the template and copy checks on that guest.
The checked copy goes under `WORK/golden/SYSTEM/FEATURES`. The feature names
use the same order and plus signs as the selection in the release catalogue.
The header identifies the base image and the layer hashes in mount order.

On a fresh setup the page streams the matching copy. A custom disk size
or RAM size uses a cold start. To remove a copy from a site, remove its
selection directory under `WORK/golden` and rebuild the page. This does not
change a user's disk.

Run `node app/test/layers.ts --goldens` with the same build inputs to
check the ordered disks and the published files for every selection.
For a site with the desktop-only selection, run
`node app/test/layers.ts golden-setup` to check the installer and IceWM.
Run `node app/test/visits.ts --desktop-first 5` to measure five pairs of
first starts. Each start has a new profile. The clock runs until a shell
command answers. The limit is 1,000 ms for the median paired difference.
Run `node app/test/visits.ts --setup-first 5` to time the installer. Each
pair approves a setup file with either the desktop alone or no programs.
The clock includes installation, the return from saved memory and the first
shell answer. The test also reports the bytes served from the first visit.
Run `node app/test/visits.ts --rejected-golden` to put the plain copy in a
selection directory. The page build must match the build with no copy there.

To check a plain build, omit `LAYERS` and use the same SDK, kernel, image
and approved plain golden for both versions. Build each page in an empty
directory. Run `diff -qr REFERENCE CANDIDATE` to compare all published files.
Run `OUT=CANDIDATE node app/test/visits.ts --plain-bytes REFERENCE 3`
to compare the bytes served through the first shell answer.
On a site that offers layers, use the same layer inputs for both versions.
Run `OUT=CANDIDATE node app/test/visits.ts --setup-plain-bytes REFERENCE 3`
to compare a text-only setup through the install review and first answer.
The same test checks the guest file after resume.

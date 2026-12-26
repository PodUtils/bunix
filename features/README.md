# features: the catalogue

`catalog.json` has everything that a person can choose for a Linux. The
wizard, "Add or remove programs" and the setup file read it. A feature
without an entry here is not in a release: the build stops.

| Field | What it is |
| --- | --- |
| `group` | One of `groups`. The page shows the groups in the order of the file |
| `title`, `line` | The name, and one sentence in plain words. The sentence says what the user can do with it |
| `short` | For a sentence such as "Debian with a desktop". Without it: the title |
| `words` | Other words that the search finds it by |
| `needs` | It brings these with it. The page says so before the choice counts |
| `not` | It cannot stand beside these. The later choice wins, and the page says what went |
| `more` | Only "Show everything" has it. Use it for each thing that a new user does not know |
| `of` | A bundle. The usual page shows the bundle, "Show everything" shows its single things |
| `one` | One of several, as a list to pick from. The key `""` is what Linux has by itself |
| `at` | A setting: the id of its field on the page "Settings". "Show everything" has its value and the way there |
| `usual` | A part of the recommended setup |

`ways` has the other ways to a Linux, such as "Use my own Linux". With `false`
the page does not show that way and loads nothing for it; its code and its tests
stay. `node app/test/own.ts offer` tests it on and off.

## How a system does it

`app/systems/SYSTEM/features.json` has the same ids. An id that is not there
is not possible with this system, and the page says that.

| Field | What it is |
| --- | --- |
| `packages` | Names for the package manager. A list without names is a feature that only switches something |
| `own.file`, `own.brings` | A package beside the system layers and the dependencies to get from the system. The build records the file digest in the release. |
| `on`, `off` | Programs with their arguments. They run as root, `on` after the installation, `off` before the removal. Each one can run twice |
| `check` | A program that ends with 0 when the feature works, and with another number when it is not there. It runs as the user |
| `memoryMiB` | The least memory with which it works well |
| `parts` | The names of its layers, if they are not the id. With no `packages`: only a layer brings it |

A switch that the image has on by itself is not possible yet: a choice is
something that setup adds.

## The proof

`app/make-features.ts` installs each feature in a browser, starts Linux
again and runs its check. Then it takes the feature away, and the check must
fail. It writes `tried.json` with the size of the download, the space and the
time. The page offers only what is in `tried.json` for this very image.

A layer brings a feature only to a new Linux, because the layers of a Linux
never change. So a feature with a layer and with `packages` is tried two times:
in its layer, and as packages in a Linux that has only what it needs. Without
the second one the build stops: "Add or remove programs" would install nothing.
A feature with a layer and no tested package cannot be added later. The page says that before the last click of setup, and in a Linux
without it.

For an installed Linux, setup uses package trials for the same system and
base image. If the site has a newer image, setup looks up the installed
image in `releases.json`. If the lookup fails, the machine keeps its
saved list of programs.

For Debian, `desktop/build.sh package` makes `bunix-desktop.deb` from the same
staged files as the desktop layer. The package build reads its dependencies
from `desktop/feature/desktop/packages.debian`. Place the package under
`LAYERS/debian` to run the package trial. A change to its bytes requires a new
trial. With no package file, the build keeps the layer-only choice.

A desktop supplied by a layer stays selected when a release offers the same
desktop as a package. Its files can exist without a `bunix-desktop` entry in
dpkg. The release owner must publish a tested package for the old image before
users can install it. The table below describes the public r9 and r10 releases.

### A newer desktop

The layer and the package have the file `/usr/share/bunix/desktop-version`:
the time of the source and a sum over the files and the package list. A release
with a later package that has another sum offers it to a Linux with an older
desktop: one time in a notice, and always in **Add or remove programs**. A later
commit with the same files offers nothing. Nothing happens before the user
chooses it. The package goes over the files of the layer, and Linux restarts
once. Settings in home folders stay.

A file of the desktop in `/etc` that the user has changed is copied to
`/var/lib/bunix/replaced` before each update and before the removal. A new copy
gets a number. The package ships the sum of each file
(`/usr/share/bunix/desktop-etc.sums`) to see a change. A layer without that
file has each file that differs copied. `sh app/test/desktop-package.sh` checks
it.

apt installs the package and its dependencies in one step. Thus apt marks only
`bunix-desktop` as asked for by the user. The removal takes only the
dependencies that the installation brought (`/var/lib/bunix/desktop-brought`)
and that nothing else needs. What the user asked apt for stays, and the page
names it. `node app/test/desktop-findings.ts byhand` checks it.

If another apt process holds the lock, setup names the process and waits.
If a package is half configured, setup shows its name. If installing the
desktop needs removal of another package, apt refuses the change.
After an interrupted program change, select **Continue** to let setup repair
the packages. Until then, apt can report an interrupted dpkg journal.
If the downloaded desktop package is damaged, setup gets a fresh copy.
If that copy is also damaged, choose "Try again" or leave out the desktop.
Run `node app/test/desktop-apt.ts lock half conflict damaged had` to check
these cases and the record of packages that the desktop must keep.

The update comes with a new version of bunix only, and only for the image that
the package was tried with. A Linux on another image gets none.
`node app/test/desktop-later.ts update update-cut` checks it with `OLD_SITE`.

After setup, the page asks Linux which packages are there
(`app/src/setup/here.ts`). It says "added" or "removed" only when Linux shows
it. `app/test/later-add.ts` adds and removes each program in this way.

    FEATURES=all sh app/build.sh all
    node app/make-features.ts debian:python debian:zsh

`node --test app/test/unit/choices.test.ts` checks the catalogue itself.

## What an r9 or r10 Linux gets when the site changes

| Part | When it changes | What the user gets |
| --- | --- | --- |
| Page, menus and setup | The browser loads the new page on a later visit. An open Linux can finish its work with the old page. | The controls of the new page. Opening it does not install packages in Linux. |
| Kernel and runtime | Linux tries the compatible kernel and runtime at a clean restart. A return from saved memory uses the previous pair. | The new kernel can run the existing disk. If the new kernel fails to start, Linux can return to the previous one. |
| Desktop code in the page | At a clean restart, a Linux with a desktop can take the new display code if the release has the same image and layer selection. | Changes to the display code can reach the browser. The files of the desktop inside Linux stay on their original layers. |
| Debian image, desktop layer and settings in Linux | A site update leaves the image and layers in place. | A text-only Linux stays text-only. A Linux with an older desktop keeps its guest programs and settings. The site update alone does not deliver the pen and sound repairs or add the Screen reader choice to that Linux. |
| Programs available as packages | The user selects a change in **Add or remove programs** and applies it. | Linux installs or removes the selected programs and their dependencies. The page checks the result in Linux. |

The release tests for these paths are in `app/test/updates.ts`,
`app/test/limits.ts` (the `update` case) and `app/test/later-add.ts`.

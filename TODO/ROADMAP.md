# Roadmap

The milestones of `bunix`. `TODO/PROGRESS.md` has the order of the work.

## M0: Repository

The rules, the record and the checks (`T-001`), the code of the product with
its history (`T-002`), and CI for each part (`T-003`).

Exit: a push that breaks a part is red.

## M1: A public beta

The kernel and the image from podos at a pin (`T-004`), a signed release
that a person can run (`T-005`), a demo site (`T-006`), and the page, the
disk, the memory and the network that carry it (`T-008` to `T-011`). The
rules of `docs/before-beta.md` (`T-015` to `T-041`) come before the first beta.

Exit: a new user opens the site in Chrome or Edge on Windows, works, closes
the browser, comes back and finds the machine. No acknowledged write is lost
in the kills and in the replayed power cuts.

## M2: Daily use

Publishing with no PC (`T-007`), translated code (`T-012`), and numbers
from a weak laptop (`T-014`).

Exit: the targets below hold against upstream in the same session.

| Item | Target |
| --- | --- |
| CoreMark | 2.5 times faster |
| Loops in `bash`, Lua or Python | 3 times faster |
| First start of `python3`, systemd boot | 1.5 times faster |
| Memory after a job and the return of memory | at most 20 percent above the value after the boot |
| Data that the second visit loads from the image | 0 |

## M3: Desktop and other hosts

The desktop (`T-013`), and native back ends behind the same interfaces.

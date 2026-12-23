# Index

Each entry of the work record, one row each, sorted by id. The entry is in
the area file that its row links.

`TODO/PROGRESS.md` has the only work order. `TODO/RULES.md` gives the
rules of the record. `TODO/issues.md` maps each GitHub issue to its
entries.

## Values

**Priority.**

- **P0**: correctness fails, data is lost, or the process stops.
- **P1**: foundation or first-release work.
- **P2**: later milestone capability.
- **P3**: follow-on improvement.

**Effort.** S is less than one day. M is some days. L is one week.

**Status.** `open`, `partial`, `blocked`, or `done` (`TODO/RULES.md`).

**Milestone.** `M0` to `M3`, as in `TODO/ROADMAP.md`.

**Category.** `defect`, `feature`, `measurement`, `release`, `chore`,
`research`, or `docs`.

## Entries

**48 entries: 12 open, 31 partial, 1 blocked, 4 done.**

| Priority | open | partial | blocked | done | total |
| --- | --- | --- | --- | --- | --- |
| P0 | 2 | 4 | 0 | 1 | 7 |
| P1 | 7 | 23 | 0 | 3 | 33 |
| P2 | 3 | 4 | 1 | 0 | 8 |
| P3 | 0 | 0 | 0 | 0 | 0 |
| **All** | 12 | 31 | 1 | 4 | 48 |

| ID | Priority | Effort | Milestone | Category | Status | Item |
| --- | --- | --- | --- | --- | --- | --- |
| [T-001](bootstrap.md) | P1 | S | M0 | chore | done | Skeleton of the repository: rules, record, checks, documents |
| [T-002](bootstrap.md) | P1 | S | M0 | chore | done | Move the code of the product here with its history |
| [T-003](bootstrap.md) | P1 | M | M0 | chore | partial | CI for the parts: types, unit tests, the disk simulator, tests in Chromium |
| [T-004](release.md) | P1 | M | M1 | release | partial | Kernel and image from podos at a pinned commit |
| [T-005](release.md) | P1 | M | M1 | release | open | Release workflow: the site as an archive, signed, with a check of the published files |
| [T-006](release.md) | P1 | S | M1 | feature | partial | The public test site |
| [T-007](release.md) | P2 | S | M2 | feature | blocked | Publish the site with no PC in between |
| [T-008](core.md) | P1 | M | M1 | feature | partial | The page: from the first visit to a saved machine |
| [T-009](core.md) | P0 | M | M1 | feature | partial | The disk: no flushed write is lost, and the space goes back |
| [T-010](core.md) | P1 | M | M1 | feature | partial | Memory: give it back without a loss, also on a PC with 4 GB |
| [T-011](core.md) | P1 | M | M1 | feature | partial | Network for each visitor through the relay of PodUtils |
| [T-012](core.md) | P1 | L | M2 | feature | partial | Packs: translated code for the common programs |
| [T-013](core.md) | P2 | L | M3 | feature | partial | The desktop of the guest on the page |
| [T-014](core.md) | P1 | M | M2 | measurement | partial | Numbers from a real weak laptop, and of our own runtime |
| [T-015](beta.md) | P0 | M | M1 | defect | partial | Disk: versions and feature flags that an old program cannot misread |
| [T-016](beta.md) | P1 | M | M1 | feature | partial | Machines have an id, and one origin can hold several |
| [T-017](beta.md) | P1 | M | M1 | feature | partial | One release manifest that the build writes and the page reads |
| [T-018](beta.md) | P1 | S | M1 | feature | partial | The hash is the name of an image and of a pack |
| [T-019](beta.md) | P1 | S | M1 | feature | partial | One id for all that a snapshot depends on |
| [T-020](beta.md) | P1 | S | M1 | feature | partial | One id for all that a pack depends on |
| [T-021](beta.md) | P1 | M | M1 | feature | partial | Updates keep the machine of a user as it is |
| [T-022](beta.md) | P0 | S | M1 | defect | done | A relay never sends the data of the guest two times |
| [T-023](beta.md) | P1 | M | M1 | feature | partial | The parts give codes, and only the page has sentences |
| [T-024](beta.md) | P2 | M | M1 | feature | open | Named boot profiles |
| [T-025](beta.md) | P1 | M | M1 | feature | partial | Four operations on the guest, with a result |
| [T-026](beta.md) | P1 | M | M1 | feature | partial | An export that can start later and elsewhere |
| [T-027](beta.md) | P1 | S | M1 | feature | partial | Copies of a machine are different machines |
| [T-028](beta.md) | P1 | S | M1 | feature | done | Uplinks have names |
| [T-029](beta.md) | P2 | S | M1 | feature | partial | Desktop protocol: version, abilities, display id |
| [T-030](beta.md) | P2 | M | M1 | feature | open | The controller of a machine does not know the page |
| [T-031](beta.md) | P1 | L | M1 | feature | partial | A system is a package, not a set of names in the page |
| [T-032](beta.md) | P1 | M | M1 | feature | partial | The page talks to the guest through one small contract |
| [T-033](beta.md) | P2 | M | M1 | feature | partial | The page asks for abilities, not for Linux |
| [T-034](beta.md) | P1 | S | M1 | feature | partial | Devices have roles |
| [T-035](beta.md) | P2 | S | M1 | feature | open | The host does not know the file system |
| [T-036](beta.md) | P1 | M | M1 | feature | open | Checks that each system must pass |
| [T-037](beta.md) | P0 | M | M1 | defect | open | An import destroys the machine before the file is read to its end |
| [T-038](beta.md) | P0 | S | M1 | defect | open | Two small writes at the same time in one block: one is lost |
| [T-039](beta.md) | P1 | S | M1 | defect | open | Faults of the log and of the match with a snapshot |
| [T-040](beta.md) | P1 | S | M1 | defect | open | Faults of the page: parts, erase, copies of packs |
| [T-041](beta.md) | P2 | S | M1 | defect | partial | Faults of the pack builder and of the clipboard of the desktop |
| [T-042](core.md) | P1 | L | M1 | feature | partial | Setup: choose a system, packages and features, as in the installer of a Linux ISO |
| [T-043](core.md) | P1 | S | M1 | feature | open | One name for each system: bunix-IMAGE-VERSION-EDITION |
| [T-044](core.md) | P1 | M | M1 | feature | partial | One design for all pages, with a small 3D scene |
| [T-045](core.md) | P1 | M | M1 | defect | open | The page compares each byte that it runs, and an update cannot mix two builds |
| [T-046](release.md) | P0 | S | M1 | defect | partial | A part of the site answered HTTP 500 for each new user |
| [T-047](release.md) | P1 | M | M1 | feature | open | From the first beta on, a machine goes on after an update |
| [T-048](release.md) | P0 | S | M1 | defect | partial | Two users never get the same machine |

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

**14 entries: 2 open, 10 partial, 2 blocked, 0 done.**

| Priority | open | partial | blocked | done | total |
| --- | --- | --- | --- | --- | --- |
| P0 | 0 | 1 | 0 | 0 | 1 |
| P1 | 2 | 8 | 1 | 0 | 11 |
| P2 | 0 | 1 | 1 | 0 | 2 |
| P3 | 0 | 0 | 0 | 0 | 0 |
| **All** | 2 | 10 | 2 | 0 | 14 |

| ID | Priority | Effort | Milestone | Category | Status | Item |
| --- | --- | --- | --- | --- | --- | --- |
| [T-001](bootstrap.md) | P1 | S | M0 | chore | partial | Skeleton of the repository: rules, record, checks, documents |
| [T-002](bootstrap.md) | P1 | S | M0 | chore | partial | Move the code of the product here with its history |
| [T-003](bootstrap.md) | P1 | M | M0 | chore | open | CI for the parts: types, unit tests, the disk simulator, tests in Chromium |
| [T-004](release.md) | P1 | M | M1 | release | blocked | Kernel and image from podos at a pinned commit |
| [T-005](release.md) | P1 | M | M1 | release | open | Release workflow: the site as an archive, signed, with a check of the published files |
| [T-006](release.md) | P1 | S | M1 | feature | partial | A public demo site on GitHub Pages |
| [T-007](release.md) | P2 | S | M2 | feature | blocked | A host with real headers and a domain of its own |
| [T-008](core.md) | P1 | M | M1 | feature | partial | The page: from the first visit to a saved machine |
| [T-009](core.md) | P0 | M | M1 | feature | partial | The disk: no flushed write is lost, and the space goes back |
| [T-010](core.md) | P1 | M | M1 | feature | partial | Memory: give it back without a loss, also on a PC with 4 GB |
| [T-011](core.md) | P1 | M | M1 | feature | partial | Network for each visitor through the relay of PodUtils |
| [T-012](core.md) | P1 | L | M2 | feature | partial | Packs: translated code for the common programs |
| [T-013](core.md) | P2 | L | M3 | feature | partial | The desktop of the guest on the page |
| [T-014](core.md) | P1 | M | M2 | measurement | partial | Numbers from a real weak laptop, and of our own runtime |

The repository: skeleton, move of the code, and CI.

# T-001: Skeleton of the repository: rules, record, checks, documents

**Source:** The owner (2026-12-23)
**Category:** chore
**Milestone:** M0
**Priority:** P1
**Effort:** S
**Status:** done

## Problem

The product has no repository of its own. Its parts are on branches of
clones of `PodUtils/podos` that nobody else can read.

## Premise

* Read: `AGENTS.md`, `docs/` and `TODO/` of `PodUtils/podswarm`,
  `PodUtils/podfs`, `PodUtils/podlog` and `PodUtils/podos`.
* The record checker, the watchers and the issue sync come from
  `PodUtils/podcrates` `v0.95.0`.

## Approach

Take the files of the skeleton repositories, with the facts of this product.
Add a gate (`scripts/check.sh`), a scan for private names and a scan of the
history for credentials.

## Prove

```sh
sh scripts/check.sh all
```

## Done

2026-12-23. `sh scripts/check.sh all HEAD` passes, and the workflows ci,
secrets and issue-sync are green on `main`. The scan of the history finds a
planted key.

# T-002: Move the code of the product here with its history

**Source:** The owner (2026-12-23)
**Category:** chore
**Milestone:** M0
**Priority:** P1
**Effort:** S
**Status:** done

## Problem

The parts app, disk, mem, net, desktop, aot and bench were written under the
directory web/ of branches of `PodUtils/podos`. The product needs them here,
with the history of each file, and their authors must be able to go on.

## Premise

* Measured on 2026-12-23: the filter keeps 76 commits of the seven parts and
  gives the same commit ids at each run.
* The filter removes the directory web/ from the paths and from the text of
  the files, and removes a link to a directory of the build machine.
* The scan of all 76 commits found no credential and no private name.
* The kernel, the image and the tests of the system stay with
  `PodUtils/podos`. The patches for the SDK come here (sdk/).

## Approach

Filter the branches with `git filter-repo`, scan the result, merge it into
`main` with the skeleton, and add the directories to `TODO/todo.toml` and to
the gate. Each author then takes the new commits of an old branch with one
command.

## Prove

```sh
git log --follow --oneline disk/src/disk.ts
sh scripts/check.sh all
```

## Done

2026-12-23. The history of app, disk, mem, net, desktop, aot and bench is
on `main` with the authors and dates of each commit. `sh scripts/check.sh all
HEAD` passes, and `git log --follow --oneline disk/src/disk.ts` shows the first
commit of the file.

# T-003: CI for the parts: types, unit tests, the disk simulator, tests in Chromium

**Source:** Skeleton (2026-12-23)
**Category:** chore
**Milestone:** M0
**Priority:** P1
**Effort:** M
**Status:** partial

## Problem

CI checks the rules and the record only. The parts have unit tests, a
simulator of crashes and tests in a real browser, and no push runs them.

## Premise

* Read: the tests need Node 24, zig 0.16, a Chromium, and the source of
  unkernel at its pin for the types of the SDK.
* The tests of the whole page also need the kernel and the image (`T-004`).
* Built: `scripts/test.sh`, `.github/workflows/ci.yml`,
  `.github/workflows/site.yml` and `scripts/live-test.mjs`.

## Approach

1. Quick jobs on each push: types, unit tests of each part, the simulator with
   a fixed seed, the checks of the disk in Chromium.
2. The site from the pinned inputs, with a small set of the end-to-end tests.
3. Long tests (kills, planted faults, many seeds) each night.
4. The tests of aot/ against the reference interpreter. They need a build of
   `kwemu`.

## Prove

```sh
node --test disk/test/*.test.ts
node disk/test/sim.ts --cases 300 --first 1
gh run list --workflow ci.yml --limit 1
```

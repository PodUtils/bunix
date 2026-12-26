# Session handoff

## Current state

Paused on 2026-12-26 after the first beta, 0.1.0 beta 1, at
<https://bunix.ajam.dev>. A new session needs only this repository.

* What is live, what is not, the open faults and the unfinished branches:
  [status.md](status.md).
* The next steps: [TODO/PROGRESS.md](../TODO/PROGRESS.md).
* How it works and where each part is: [design.md](design.md).
* Build, test, release and the way back: [maintenance.md](maintenance.md).

## First steps for a new session

Follow [AGENTS.md](../AGENTS.md), "Start here after a pause".

## What is not in this repository

* The private test machines, their scripts and their logs. Numbers in the
  documents name the kind of machine, not the machine.
* The login of GitHub and the key of Cloudflare. The owner has them. A
  publication needs both (`deploy/README.md`).
* Work that was not pushed at the pause ([status.md](status.md), "Unfinished
  work").

## Open blockers and questions

* The kernel and the image come from `PodUtils/podos` at the commit in
  `inputs.lock.json`. That commit is in `main` of podos. The pull requests
  `PodUtils/podos#70` and `#81` are closed. The files of a build come from the
  release `testing` of this repository (`T-004`).
* The relay for web pages: `PodUtils/podcrates#351` is closed. The page still
  has its own client (`net/src/forward.ts`, `T-011`).
* `Q1` in [TODO/PROGRESS.md](../TODO/PROGRESS.md).

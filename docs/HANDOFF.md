# Session handoff

## Current state

The repository has the rules, the record, the checks and the documents. The
code of the product moves here from its first place with its history
(`T-002`). No release and no public site exists.

## First steps for a new session

1. Read `AGENTS.md`, `TODO/PROGRESS.md`, `docs/decisions.md`,
   `docs/hosted-sessions.md`, `docs/maintenance.md`, and `docs/design.md`.
2. Run `sh scripts/session-start.sh` (on Gemini / Antigravity Cloud, run
   `sh scripts/session-start.sh --no-watchers` and start the daemon tasks
   `--run-watcher watch` and `--run-watcher runs`). Load
   `. ./scripts/cloud-env.sh`.
3. Run `sh scripts/check.sh`.
4. Continue with the work order of `TODO/PROGRESS.md`.

## Open blockers and questions

* The kernel and the image come from a branch of `PodUtils/podos` that is
  not published (`T-004`).

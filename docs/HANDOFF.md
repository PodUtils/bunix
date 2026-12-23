# Session handoff

## Current state

The code of the product is here with its history (`T-002`). The page has a new
layout: a release names each part by its SHA-256, each machine has an id, and
each system is a package (app/systems). Its types and its unit tests pass.

These checks are red on `main` until their owners finish the change to the
new layout:

* `site.yml`: the page does not start Linux with the new layout.
* `ci.yml`, types: the test page of the desktop uses the old names of app/.
* `ci.yml`, browser: the check "export and import" of the disk.

No beta release exists: the rules of `docs/before-beta.md` come first (`T-015`
to `T-041`). The public site is <https://bunix.ajam.dev> (`deploy/README.md`).
Publish only a site that `site.yml` tested.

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

* The kernel and the image are in the draft pull request `PodUtils/podos#70`.
  Until it is merged, their files come from the release `testing` (`T-004`).
* The relay for web pages is in the draft pull request
  `PodUtils/podcrates#351` (`T-011`).

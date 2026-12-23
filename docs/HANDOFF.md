# Session handoff

## Current state

The code of the product is here with its history (`T-002`). The page has a new
layout: a release names each part by its SHA-256, each machine has an id, and
each system is a package (app/systems). Its types and its unit tests pass.

`site.yml` builds the site from the release `testing` and starts it as a user
would. Publish only such a site: `scripts/publish-site.sh`.

No beta release exists: the rules of `docs/before-beta.md` come first (`T-015`
to `T-041`). The public site is <https://bunix.ajam.dev> (`deploy/README.md`).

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

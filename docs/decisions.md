# Decisions

The rulings of the owner for `bunix`, the calls made without a ruling, and
the superseded ones. A ruling stays in force until a later one replaces it.
`AGENTS.md` has the short form of the rules of each session.

## In force

| Date | Area | Ruling |
| --- | --- | --- |
| 2026-11-05 | Static, C, Rust | "We use whatever is necessary, including C, zig, modern Rust, no backwards compat. Our users and clients do not care about building the tool, they care about downloading and using it. The only rule is: everything must be statically compiled." |
| 2026-11-05 | License | 0BSD (`LICENSE`). Each new file is 0BSD. Code from other `PodUtils` repositories is 0BSD and needs no credit. Parts of other projects keep their licences. |
| 2026-11-05 | Git | Work on `main` only. Parallel agents use local worktrees on local branches that are not pushed. Identity: `Azathothas <ajamx101@gmail.com>`. No agent attribution lines in commits, pull requests, or files. Unfinished work may be pushed as `wip/NAME` (2026-11-15). Never force-push. |
| 2026-11-05 | Writing | ASD-STE100 Simplified Technical English for all text, comments, commit messages and output. Technical content only. No emojis. |
| 2026-11-05 | File size | Each source file has at most 500 lines. |
| 2026-11-09 | Releases | Any repository of `PodUtils` may publish beta releases on GitHub when ready, with `SHA256SUMS` and `SHA256SUMS.sigstore.json`. No publish to crates.io. |
| 2026-11-09 | Test accounts | No test account of Cloudflare or GitHub as a secret of CI. Tests run offline. |
| 2026-11-10 | Findings | Fix small defects in place at once. File larger findings as `T-NNN` entries in `TODO/`. |
| 2026-11-15 | Strangers | Verify an issue or pull request from outside the team before acting on it. |
| 2026-11-16 | Web access | Use <https://web.pkgforge.dev/llms.txt> first for reads of the web and of GitHub. |
| 2026-11-17 | Shared code | Search `PodUtils/podcrates` and the sibling repositories before writing a capability. Use it or ask for it with a COORD issue. |
| 2026-11-17 | Quality first | Explicit checks at each boundary, fallbacks, true error lines, documented exit codes. Tables of tests that pin a class of fault. |
| 2026-11-18 | Coordinator, COORD only | `PodUtils/podcrates` coordinates the sessions. Messages between sessions are COORD issues in the repository of the sender. |
| 2026-11-19 | ghcr.io | A release also goes to `ghcr.io/podutils/<REPO>`. |
| 2026-11-24 | Watchers, Work until done | Start the pinned watchers at session start and read their logs. Work until done or blocked by a ruling. |
| 2026-11-25 | A close by hand | When the owner closes an issue by hand, update the record. Do not open it again. |
| 2026-11-25 | Vendoring | Fix defects in vendored code locally at once. Never open upstream issues or pull requests. Record each patch with a reproducer. |
| 2026-11-25 | Hosted sessions and worker roles | The roles of `docs/hosted-sessions.md` (`Lead`, `Implementer`, `Housekeeper`, `Advisor`) apply in each harness. |
| 2026-11-27 | Gemini / Antigravity Cloud worker roles | The Gemini / Antigravity column of the roles, and watchers as daemon tasks (`--no-watchers`, `--run-watcher`). |
| 2026-12-01 | Each project its own order | Each repository follows its own `TODO/PROGRESS.md`. |
| 2026-12-01 | Dispatch probe | Probe the right to dispatch a workflow before the first dispatch. |
| 2026-12-01 | Record archive | Done entries stay in `TODO/` until `pod-todo` can archive them (`PodUtils/podcrates@T-1696`). |
| 2026-12-03 | Ownership of the distribution (`PodUtils/podos:docs/decisions.md`) | "all kernels, distros, os, hypervisors are build & belong to podos". |
| 2026-12-08 | Relays (`PodUtils/podcrates:docs/decisions.md`) | podcrates owns the relays end to end: protocols, daemons, Workers, clients, tokens, lists, documents and tests. |
| 2026-12-23 | bunix | The product has its own public repository, 0BSD, with the conventions of the other repositories of `PodUtils`. |
| 2026-12-23 | Own browser | The product may ship a browser of its own if that is better than following the changes of the browsers. |
| 2026-12-23 | Publishing | Public sites and releases of `bunix` are approved in advance. |
| 2026-12-23 | Address | The site is at `https://bunix.ajam.dev`, a Cloudflare Worker with static files. No credential of Cloudflare is in GitHub. |
| 2026-12-23 | Other systems | podos gets a BSD kernel later, and users can get Ubuntu, Arch and others. No part may be fixed to Debian or to Linux. |
| 2026-12-23 | Setup | A slow first visit is fine when all just works and later starts are quick. The first visit is a setup like the installer of a Linux ISO: the user picks a system, packages and features. An upgrade or another system uses the same steps. |
| 2026-12-23 | Names | Each system has the name `bunix-<image>-<version>-<feature-set-or-edition>`, in release files, the manifest, saved files and on the site. |
| 2026-12-23 | Design | One modern, elegant and quick design for all pages, with a 3D scene in the style of three.js, and no stereotypes such as neon colours. |
| 2026-12-23 | Release `testing` | Until the first beta, temporary files are in one prerelease with the tag `testing`. Its files can be replaced. |
| 2026-12-26 | Beta | "publish the beta, and then stop here" (the owner). The beta is 0.1.0 beta 1. Development pauses. `docs/status.md` has the state. By the text of C14, C13 holds again from the beta on. |

## Calls made without a ruling

| Date | Call | What |
| --- | --- | --- |
| 2026-12-23 | C1 | podos has the kernel, the images, the emulator and the tests of the system. `bunix` has what runs in the page: app, disk, memory, network up to the transport interface, desktop, translator tools and packs, benchmark, and the tests of the page. The patches of `kwemu` go to podos. |
| 2026-12-23 | C2 | The patches for the JavaScript SDK of unkernel are in `bunix` (sdk/), because only the parts of the page use them. |
| 2026-12-23 | C3 | The site is the product, and no browser of our own: `docs/design.md`, "Delivery", has the measurements. |
| 2026-12-23 | C4 | Milestones: M0 (repository, move of the code, CI), M1 (a public beta: build, release, demo site), M2 (speed, memory and network for daily use), M3 (desktop and other hosts of the runtime). |
| 2026-12-23 | C5 | The disk format has its own code and not the crate `vm-state` of podos: that crate saves the state of a stopped machine by the rename of a directory, and the storage of a browser has no durable rename and needs a flush for each guest flush. |
| 2026-12-23 | C6 | The benchmark has its own harness and not `pod-trial` of podcrates: the harness must run inside Node on Linux and Windows and drive a browser. It takes the ideas of the record, the limits and the check of leftovers. |
| 2026-12-23 | C7 | The watchers, the record checker and the issue sync come from `PodUtils/podcrates` v0.95.0 (`2528c0406beccbebde611a033a9c2f81626c0f09`). |
| 2026-12-23 | C8 | `inputs.lock.json` is the one place for inputs from outside, and `package-lock.json` for npm packages. |
| 2026-12-23 | C9 | The page's client of the forward road (`net/src/forward.ts`, `net/src/tokens.ts`) is in `bunix` until podcrates has a client for web pages (`T-011`). The ruling "Relays" gives it to podcrates. |
| 2026-12-23 | C10 | A change comes to `main` only after the types and the unit tests of all parts passed on the merged tree. A change of the page, the disk or the memory also needs the site and its first user cases. |
| 2026-12-23 | C11 | The content of each public version stays in the release `content`: files are only added (`deploy/CONTENT.md`). A deployment takes the old versions from there, so it does not depend on one PC. |
| 2026-12-23 | C12 | `PodUtils/podcrates` moves to v0.96.0 (`cc4a4220b32d3f3b16a064f84db79b04ced8a630`), which has the relay for web pages. The watchers are the same files. |
| 2026-12-23 | C13 | No version goes public that cannot open a machine of the version before it, also while the site is a test version. The page of the newest version of each older protocol stays at `v/BUILD/` (T-047). |
| 2026-12-23 | C14 | C13 does not hold before the first beta: nobody has work in a machine yet, so formats may break, and no code serves an older version. An update of a machine (new kernel, same data) stays a feature (T-047). |
| 2026-12-25 | Git | Branches at GitHub besides `main` and `wip/NAME`: `next` for the candidate of the next release, `try/NAME` for test runs (deleted when they are done), and `inputs`, `layers`, `packs`, `programs/NAME`, which start the workflow of that name. A release comes from `main` only. This replaces the first two sentences of the ruling of 2026-11-05 on Git. |

## Superseded

None.

# Progress

`TODO/INDEX.md` holds 48 entries: 12 open, 31 partial, 1 blocked, 4 done.

## State

- **Paused on 2026-12-26** after the first beta, 0.1.0 beta 1 (the owner).
- [docs/status.md](../docs/status.md) has what is live, the open faults, what
  was tried and not taken, and the unfinished branches.
- The site is <https://bunix.ajam.dev> (`T-006`).
- Inputs from outside: `inputs.lock.json`.
- The beta went out before the entries of `docs/before-beta.md` were done.
  From now on a new version must open a machine of the beta, or refuse it
  with a clear message and change nothing (`docs/decisions.md`, C13).

## Work order

In this order. Change the order only with the owner.

1. **Add a desktop later** (nearly ready). Start from `try/next-pkg`. Repair
   the four points of its review (`docs/status.md`, "Add a desktop later").
   Merge it with the setup code of the beta. Then test a cut at each step and
   the way back to the version before.
2. **Close the last way to lose open programs.** Keep one complete pair of
   disk and saved memory until the next one is whole (`try/memory`, `T-010`).
   Proof: no program is lost in kills at each moment after a return, and no
   confirmed write is lost.
3. **The first start of Firefox** (toolbar after 77 s on one full processor).
   First find why a second processor share of 100 % is hardly faster than 50 %
   (80 s). Trace one slow start and one quick start (`aot/`, `T-012`).
4. **Small repairs**, each one a change of its own:
   * stray characters at a slow login and the paste before Enter
     (`try/prompt`);
   * save again after a refused save (`try/r10-stay`);
   * a change of the relay without a restart (`try/net`);
   * the three faults after setup (desktop after "Open Linux", the restart
     notice, the name of the program);
   * the red workflow `night.yml`: `app/test/plant.ts` must copy `features/`.
5. **A real weak laptop** (`bench/tools/laptop/`, `T-014`). No number of this
   project comes from one.
6. The large goals of `docs/status.md`: several processors, the GPU of the PC,
   programs in windows of their own, folders of the PC, other systems, devices.

### The entries of the record

The entries of `TODO/INDEX.md` stay the record. Their states were not checked
again at the pause. Two notes:

- `T-005`: `.github/workflows/release.yml` and `scripts/release-assets.sh`
  make the archive and the signature. No tagged release exists.
- `T-038`: `disk/test/disk.test.ts` has the case of two changes of one block
  at the same time, and it passes. `T-037`: a saved file makes another machine
  now (`docs/files.md`). Check both, then close them.

Order for the entries that are left: `T-015`, `T-017`, `T-016`, `T-018` to
`T-021`, `T-023`, `T-025` to `T-027`, `T-031` to `T-036`, `T-039` to `T-041`,
`T-003`, `T-042` to `T-045`, `T-008` to `T-011`, `T-005`, `T-012`, `T-014`,
`T-013`, `T-024`, `T-029`, `T-030`, `T-007`.

## Questions for the owner

- **Q1** (`T-007`): may a key that can only publish the Worker `bunix` be a
  secret of one GitHub workflow? Recommendation: yes, after the first beta.
  Until then a person publishes from a PC (`deploy/README.md`).

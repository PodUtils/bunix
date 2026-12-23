# Progress

`TODO/INDEX.md` holds 48 entries: 11 open, 32 partial, 1 blocked, 4 done.

## State

- The code of the product is here with its history (`T-002`).
- CI checks the parts and starts the site. The test site is
  <https://bunix.ajam.dev> (`T-006`).
- No beta release exists. All paths, names and formats can still change.
- Inputs from outside: `inputs.lock.json`.

## Work order

1. `T-015`, `T-037`, `T-038`: faults that can lose or repeat data.
2. `T-017`: the release manifest. Then `T-016`, `T-018` to `T-021`, `T-023`,
   `T-025` to `T-027`, and the rules for other systems, `T-031` to `T-036`.
3. `T-039` to `T-041`: the other faults of the audit.
4. `T-003`: the long tests each night.
5. `T-042` to `T-044`: the setup, the names, the design. `T-045`: what the page
   runs and updates.
6. `T-008` to `T-011`: finish the page, the disk, the memory and the network.
7. `T-005`: the first beta release.
8. `T-012`, `T-014`: speed, numbers from a laptop.
9. `T-013`, `T-024`, `T-029`, `T-030`: the desktop and other hosts.
10. `T-007`: publish with no PC in between.

## Questions for the owner

- **Q1** (`T-007`): may a key that can only publish the Worker `bunix` be a
  secret of one GitHub workflow? Recommendation: yes, after the first beta.
  Until then a person publishes from a PC (`deploy/README.md`).

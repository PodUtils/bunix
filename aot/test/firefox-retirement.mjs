// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';

// The three snapshots belong to one guest and one click.
export function packRetirement(active, before, toolbar, page) {
  const counts = [before, toolbar, page].map(sample => {
    const d = sample?.diagnostic;
    assert.ok(d, 'missing pack diagnostic at click, toolbar or page');
    assert.equal(d.packActive, active, 'unexpected active pack count');
    assert.equal(d.packErrors, 0, 'the kernel refused a pack');
    assert.ok(Number.isSafeInteger(d.packInsns) && d.packInsns >= 0, 'invalid pack instruction count');
    if (!active) assert.equal(d.packInsns, 0, 'pack instructions with all packs off');
    return d.packInsns;
  });
  const throughToolbar = counts[1] - counts[0];
  assert.ok(counts[2] >= counts[1], 'pack instruction count decreased');
  if (active) assert.ok(throughToolbar > 0, 'the solo pack retired no instructions in the toolbar interval');
  return {throughToolbar, throughPage: counts[2] - counts[0]};
}

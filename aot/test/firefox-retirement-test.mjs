// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { packRetirement } from './firefox-retirement.mjs';

const sample = (packActive, packInsns, packErrors = 0) => ({diagnostic: {packActive, packInsns, packErrors}});
const checked = (active, counts) => packRetirement(active, ...counts.map(n => sample(active, n)));

assert.deepEqual(checked(1, [125, 135, 138]), {throughToolbar: 10, throughPage: 13});
assert.deepEqual(checked(0, [0, 0, 0]), {throughToolbar: 0, throughPage: 0});
assert.throws(() => checked(1, [125, 125, 150]), /no instructions in the toolbar interval/);
assert.throws(() => checked(1, [125, 130, 127]), /decreased/);
assert.throws(() => checked(0, [1, 1, 1]), /all packs off/);
assert.throws(() => packRetirement(1, sample(2, 10), sample(2, 11), sample(2, 12)), /active pack count/);
assert.throws(() => packRetirement(1, sample(1, 0), null, sample(1, 3)), /missing pack diagnostic/);
assert.throws(() => packRetirement(1, sample(1, 0), sample(1, 1, 1), sample(1, 3)), /refused a pack/);
console.log('Checked solo retirement through the toolbar and page. Checked the off case and six invalid samples.');

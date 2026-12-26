// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import {clickPackResult, packDelivery} from './firefox-click-pack.mjs';

const digest = 'b'.repeat(64);
const tab = sample => ({p: {evaluate: async () => sample}});
const loaded = tab({clicked: 100, acknowledged: 130});
assert.deepEqual(await clickPackResult(loaded, 'first', 100, 200), {loadMs: 30, beforeToolbar: true});
assert.deepEqual(await clickPackResult(loaded, 'return', 100, 120), {loadMs: 30, beforeToolbar: false});
await assert.rejects(clickPackResult(loaded, 'first', 99, 200), /different click/);
await assert.rejects(clickPackResult(tab({error: 'invalid module'}), 'first', 100, 200), /invalid module/);
const site = {main: {packs: []}, asked: [], sentOf: () => 0};
assert.equal(packDelivery(site, digest, 'stock', 1).selected, false);
site.asked.push('/c/' + digest + '/firefox.wasm');
assert.throws(() => packDelivery(site, digest, 'stock', 1), /unselected pack requested/);
console.log('Checked the click, worker acknowledgement and zero requests in the control.');

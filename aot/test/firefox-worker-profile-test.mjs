// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import {workerSamples} from './firefox-worker-profile.mjs';

function node(id, name, children, wasm = true) {
  return {id, children, callFrame: {functionName: name, url: wasm ? 'wasm://wasm/module' : ''}};
}
const nodes = [node(1, '(root)', [2, 4, 5], false), node(2, 'z_erofs_zstd_decompress', [3]),
  node(3, 'ZSTD_decompressStream', []), node(4, 'z_erofs_zstd_decompress', [], false),
  node(5, 'ZSTD_decompressStream', [])];
const profile = {nodes, samples: [3, 2, 3, 4, 5], timeDeltas: [2000, 2000, 2000, 2000, 2000]};
assert.equal(workerSamples(profile).erofsZstdSamples, 3);
assert.equal(workerSamples(profile).samples, 5);
assert.throws(() => workerSamples({...profile, timeDeltas: []}), /incomplete/);
assert.throws(() => workerSamples({...profile, samples: [99], timeDeltas: [1]}), /invalid/);
console.log('The VM profile counts EROFS Zstandard frames and their descendants.');

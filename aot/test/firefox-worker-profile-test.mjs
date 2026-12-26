// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import {workerSamples} from './firefox-worker-profile.mjs';

function node(id, name, children, wasm = true) {
  return {id, children, callFrame: {functionName: name, url: wasm ? 'wasm://wasm/module' : ''}};
}
const nodes = [node(1, '(root)', [2, 4, 5, 6], false), node(2, 'z_erofs_zstd_decompress', [3]),
  node(3, 'ZSTD_decompressStream', []), node(4, 'z_erofs_zstd_decompress', [], false),
  node(5, 'ZSTD_decompressStream', []), node(6, 'user_mode_loop', [])];
const profile = {nodes, samples: [3, 2, 3, 4, 5], timeDeltas: [2000, 2000, 2000, 2000, 2000]};
assert.equal(workerSamples(profile).erofsZstdSamples, 3);
assert.equal(workerSamples(profile).samples, 5);
assert.throws(() => workerSamples({...profile, timeDeltas: []}), /incomplete/);
assert.throws(() => workerSamples({...profile, samples: [99], timeDeltas: [1]}), /invalid/);
console.log('The VM profile counts EROFS Zstandard frames and their descendants.');

const asset = 'https://release.invalid/c/digest/unkernel.wasm';
const streamed = structuredClone(profile);
for (const i of [2, 3, 6]) streamed.nodes.find(n => n.id === i).callFrame.url = asset;
const stats = workerSamples(streamed, asset);
assert.equal(stats.erofsZstdSamples, 3);
assert.equal(stats.kernelLeafSamples, 3);
assert.equal(workerSamples(streamed, asset + '.other').erofsZstdSamples, null);
streamed.nodes[4].callFrame.functionName = 'z_erofs_zstd_decompress';
assert.equal(workerSamples(streamed, asset).erofsZstdSamples, 3);
const withoutUnpack = workerSamples({...streamed, samples: [6], timeDeltas: [2000]}, asset);
assert.equal(withoutUnpack.erofsZstdSamples, 0);
console.log('The streamed kernel URL counts its EROFS stacks. An unidentified kernel gives no count.');

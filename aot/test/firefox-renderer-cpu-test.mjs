// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { rendererSample, rendererInterval } from './firefox-renderer-cpu.mjs';

async function sample(times, ...processInfo) {
  const page = {evaluate: async () => times.shift()};
  const session = {send: async method => {
    assert.equal(method, 'SystemInfo.getProcessInfo');
    return {processInfo};
  }};
  return rendererSample(session, page);
}
const renderer = (id, cpuTime) => ({id, type: 'renderer', cpuTime});
const a = await sample([20, 21], renderer(1, 4), renderer(2, 8));
const b = await sample([305, 306], renderer(2, 8.2), renderer(1, 4.3), {type: 'browser', cpuTime: 99});
assert.deepEqual(rendererInterval(a, b, 25, 300), {elapsedMs: 275, rendererCpuMs: 500, changed: false,
  beforeRenderers: 2, afterRenderers: 2, startOffsetMs: [-5, -4], endOffsetMs: [5, 6]});
for (const processes of [[renderer(1, 5)], [renderer(2, 9), renderer(3, 2)]]) {
  const c = await sample([304, 305], ...processes);
  assert.equal(rendererInterval(a, c, 25, 300).rendererCpuMs, null);
}
await assert.rejects(sample([2, 3], renderer(1, 2), renderer(1, 2)), /invalid/);
await assert.rejects(sample([2, 3], renderer(1, NaN)), /invalid/);
await assert.rejects(sample([2, 3]), /missing/);
assert.throws(() => rendererInterval(b, a, 25, 300), /interval/);
const lower = await sample([306, 307], renderer(2, 7));
assert.throws(() => rendererInterval(a, lower, 25, 300), /decreased/);
console.log('Renderer CPU sums, clock offsets and process changes passed.');

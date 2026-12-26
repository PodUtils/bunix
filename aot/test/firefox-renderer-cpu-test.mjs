// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { workerSchedSample, workerSchedChange } from './firefox-worker-sched.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boxCpuSample, boxCpuChange } from './firefox-box-cpu.mjs';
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
const before = {...a, box: {usageUs: 5, throttledUs: 2, throttledPeriods: 1, pressureUs: 2}};
const after = {...b, box: {usageUs: 12, throttledUs: 6, throttledPeriods: 3, pressureUs: 10}};
assert.deepEqual(rendererInterval(before, after, 25, 300).boxCpu,
  {usageUs: 7, throttledUs: 4, throttledPeriods: 2, pressureUs: 8});
assert.throws(() => rendererInterval(before, b, 25, 300), /missing cgroup/);
assert.throws(() => rendererInterval(before, {...after, box: {...after.box, usageUs: 4}}, 25, 300), /decreased/);
console.log('Box CPU use, pressure and throttling deltas passed.');

const group = mkdtempSync(join(tmpdir(), 'firefox-cgroup-'));
try {
  writeFileSync(join(group, 'cgroup.procs'), String(process.pid));
  writeFileSync(join(group, 'cpu.stat'), 'usage_usec 12\nnr_throttled 1\nthrottled_usec 3\n');
  writeFileSync(join(group, 'cpu.max'), '50000 100000\n');
  const processes = [{type: 'browser', id: 42}, renderer(57, 0)];
  const readBox = () => boxCpuSample(processes, group);
  assert.throws(readBox, /share the measured cgroup/);
  writeFileSync(join(group, 'cgroup.procs'), [process.pid, 42, 57].join('\n'));
  const missing = readBox();
  assert.equal(missing.pressureUs, null);
  assert.deepEqual(boxCpuChange(missing, missing),
    {quota: '50000 100000', usageUs: 0, throttledUs: 0, throttledPeriods: 0, pressureUs: null,
      cpuFullPressureUs: null, ioPressureUs: null, ioFullPressureUs: null});
  writeFileSync(join(group, 'cpu.pressure'), 'some avg10=0.00 total=19\n');
  const present = readBox();
  assert.throws(() => boxCpuChange(present, {...present, quota: '100000 100000'}), /quota changed/);
  assert.equal(present.pressureUs, 19);
  assert.throws(() => boxCpuChange(missing, present), /missing cgroup counter/);
  writeFileSync(join(group, 'io.pressure'), 'some avg10=0.00 total=81\nfull avg10=0.00 total=23\n');
  writeFileSync(join(group, 'cpu.pressure'), 'some avg10=0.00 total=21\nfull avg10=0.00 total=11\n');
  const start = readBox();
  writeFileSync(join(group, 'io.pressure'), 'some avg10=0.00 total=97\nfull avg10=0.00 total=29\n');
  writeFileSync(join(group, 'cpu.pressure'), 'some avg10=0.00 total=42\nfull avg10=0.00 total=13\n');
  const end = readBox();
  assert.deepEqual(boxCpuChange(start, end), {quota: '50000 100000', usageUs: 0, throttledUs: 0,
    throttledPeriods: 0, pressureUs: 21, cpuFullPressureUs: 2, ioPressureUs: 16, ioFullPressureUs: 6});
  assert.throws(() => boxCpuChange(start, present), /missing cgroup counter|decreased/);
  writeFileSync(join(group, 'io.pressure'), 'some total=4\nfull total=invalid\n');
  assert.throws(readBox, /invalid cgroup counter/);
  writeFileSync(join(group, 'cpu.pressure'), 'some total=invalid\n');
  assert.throws(readBox, /invalid cgroup counter/);
} finally {
  rmSync(group, {recursive: true});
}
console.log('CPU and I/O stall totals passed with full, partial and missing pressure interfaces.');

const task = mkdtempSync(join(tmpdir(), 'firefox-task-'));
try {
  const path = join(task, 'schedstat');
  writeFileSync(path, '1000000 2000000 10\n');
  await using file = await open(path, 'r');
  const first = await workerSchedSample(file);
  writeFileSync(path, '5000000 2500000 12\n');
  const last = await workerSchedSample(file);
  assert.deepEqual(workerSchedChange(first, last), {runningMs: 4, runQueueMs: 0.5, slices: 2});
  assert.throws(() => workerSchedChange(last, first), /decreased/);
  for (const row of ['', '0 0 0\n', '1000 0\n']) {
    writeFileSync(path, row);
    await assert.rejects(workerSchedSample(file), /scheduler counters/);
  }
} finally {
  rmSync(task, {recursive: true});
}
console.log('The VM thread counters distinguish CPU execution and run queue delay.');

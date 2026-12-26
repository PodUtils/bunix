// SPDX-License-Identifier: 0BSD
// Sample the whole benchmark cgroup while the browser runs in the main box.
import { readFileSync } from 'node:fs';

function counter(line, label, pattern) {
  const value = Number(pattern.exec(line)?.[1]);
  if (!Number.isSafeInteger(value) || value < 0) throw Error('invalid cgroup counter: ' + label);
  return value;
}

function pressure(read, resource) {
  let rows;
  try {
    rows = read(resource + '.pressure');
  } catch (error) {
    if (['ENOENT', 'EOPNOTSUPP'].includes(error.code)) return {some: null, full: null};
    throw error;
  }
  const some = counter(rows, resource + ' some', /^some [^\n]*\btotal=(\d+)$/m);
  // Older kernels can omit the full CPU stall counter.
  const full = /^full /m.test(rows) ? counter(rows, resource + ' full', /^full [^\n]*\btotal=(\d+)$/m) : null;
  return {some, full};
}

export function boxCpuSample(processInfo, group = '/sys/fs/cgroup') {
  const read = name => readFileSync(group + '/' + name, 'utf8');
  const members = new Set(read('cgroup.procs').trim().split('\n').map(Number));
  const selected = processInfo.filter(p => p.type === 'browser' || p.type === 'renderer');
  if (!members.has(process.pid) || !selected.some(p => p.type === 'browser') ||
      !selected.some(p => p.type === 'renderer') || !selected.every(p => members.has(p.id))) {
    throw Error('the benchmark, browser and renderers must share the measured cgroup');
  }
  const quota = read('cpu.max').trim();
  if (!/^(max|[1-9][0-9]*) [1-9][0-9]*$/.test(quota)) throw Error('invalid CPU quota');
  const stat = read('cpu.stat');
  const cpu = pressure(read, 'cpu');
  const io = pressure(read, 'io');
  return {
    quota,
    usageUs: counter(stat, 'usage_usec', /^usage_usec (\d+)$/m),
    throttledUs: counter(stat, 'throttled_usec', /^throttled_usec (\d+)$/m),
    throttledPeriods: counter(stat, 'nr_throttled', /^nr_throttled (\d+)$/m),
    pressureUs: cpu.some, cpuFullPressureUs: cpu.full,
    ioPressureUs: io.some, ioFullPressureUs: io.full,
  };
}

export function boxCpuChange(before, after) {
  const delta = {};
  for (const key of Object.keys(before)) {
    if (key === 'quota') {
      if (before.quota !== after.quota) throw Error('CPU quota changed during launch');
      delta.quota = after.quota;
      continue;
    }
    if (['pressureUs', 'cpuFullPressureUs', 'ioPressureUs', 'ioFullPressureUs'].includes(key) && before[key] === null && after[key] === null) {
      delta[key] = null;
      continue;
    }
    if (!Number.isSafeInteger(before[key]) || !Number.isSafeInteger(after[key])) {
      throw Error('missing cgroup counter: ' + key);
    }
    const n = after[key] - before[key];
    if (!Number.isSafeInteger(n) || n < 0) throw Error('cgroup counter decreased: ' + key);
    delta[key] = n;
  }
  return delta;
}

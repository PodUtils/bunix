// SPDX-License-Identifier: 0BSD
// Sample the whole benchmark cgroup while the browser runs in the main box.
import { readFileSync } from 'node:fs';

function counter(line, label, pattern) {
  const value = Number(pattern.exec(line)?.[1]);
  if (!Number.isSafeInteger(value) || value < 0) throw Error('invalid cgroup counter: ' + label);
  return value;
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
  let pressureUs = null;
  try {
    pressureUs = counter(read('cpu.pressure'), 'some total', /^some [^\n]*\btotal=(\d+)$/m);
  } catch (error) {
    // Some kernels provide quota statistics without pressure accounting.
    if (!['ENOENT', 'EOPNOTSUPP'].includes(error.code)) throw error;
  }
  return {
    quota,
    usageUs: counter(stat, 'usage_usec', /^usage_usec (\d+)$/m),
    throttledUs: counter(stat, 'throttled_usec', /^throttled_usec (\d+)$/m),
    throttledPeriods: counter(stat, 'nr_throttled', /^nr_throttled (\d+)$/m),
    pressureUs,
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
    if (key === 'pressureUs' && before[key] === null && after[key] === null) {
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

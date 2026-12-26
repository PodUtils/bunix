// SPDX-License-Identifier: 0BSD
// Sample the whole benchmark cgroup while the browser runs in the main box.
import { readFileSync } from 'node:fs';

function counter(line, label, pattern) {
  const value = Number(pattern.exec(line)?.[1]);
  if (!Number.isSafeInteger(value) || value < 0) throw Error('invalid cgroup counter: ' + label);
  return value;
}

export function boxCpuSample(group = '/sys/fs/cgroup') {
  const read = name => readFileSync(group + '/' + name, 'utf8');
  if (!read('cgroup.procs').split('\n').includes(String(process.pid))) {
    throw Error('the benchmark must run in the measured cgroup');
  }
  const stat = read('cpu.stat');
  let pressureUs = null;
  try {
    pressureUs = counter(read('cpu.pressure'), 'some total', /^some [^\n]*\btotal=(\d+)$/m);
  } catch (error) {
    // Some kernels provide quota statistics without pressure accounting.
    if (!['ENOENT', 'EOPNOTSUPP'].includes(error.code)) throw error;
  }
  return {
    usageUs: counter(stat, 'usage_usec', /^usage_usec (\d+)$/m),
    throttledUs: counter(stat, 'throttled_usec', /^throttled_usec (\d+)$/m),
    throttledPeriods: counter(stat, 'nr_throttled', /^nr_throttled (\d+)$/m),
    pressureUs,
  };
}

export function boxCpuChange(before, after) {
  const delta = {};
  for (const key of Object.keys(before)) {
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

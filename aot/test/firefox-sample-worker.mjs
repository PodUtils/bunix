// SPDX-License-Identifier: 0BSD
// Use the SDK instruction sampler on a disposable site.
import './firefox-counters.mjs';
import { serveFirefoxTrial } from './firefox-trial-vm.mjs';

const period = 1000000;
const previous = new WeakMap();

async function sample(vm, starting) {
  const report = await vm.kernel.profile();
  if (!report || report.insnPeriod !== period || report.cpus !== 1 || report.timeSampling) {
    throw Error('missing single-CPU instruction sampler');
  }
  const key = s => JSON.stringify([s.path, s.off, s.pid]);
  if (starting) {
    if (previous.has(vm)) throw Error('Firefox sample already started');
    previous.set(vm, {totals: report.totals, where: report.where, sites: new Map(report.sites.map(s => [key(s), s.insnSamples]))});
    return;
  }
  const before = previous.get(vm);
  if (!before) throw Error('Firefox sample has no start');
  const sites = [];
  let total = 0;
  for (const site of report.sites) {
    const count = site.insnSamples - (before.sites.get(key(site)) ?? 0);
    if (count < 0) throw Error('Firefox instruction count went backwards');
    if (count) sites.push({path: site.path, off: site.off, pid: site.pid, count});
    total += count;
  }
  const samples = report.totals.insns - before.totals.insns;
  const dropped = report.totals.dropped - before.totals.dropped;
  const where = Object.fromEntries(['file', 'anon', 'noName', 'unknown'].map(
    field => [field, report.where[field] - before.where[field]]));
  previous.delete(vm);
  if (!samples || samples !== total || Object.values(where).reduce((a, b) => a + b, 0) !== total || dropped < 0) throw Error('incomplete Firefox instruction counts');
  return {period, samples, dropped, where, sites};
}

serveFirefoxTrial({
  firefoxSampleStart: vm => sample(vm, true),
  firefoxSampleEnd: vm => sample(vm, false),
}, {profile: {hz: 0, insns: period}});

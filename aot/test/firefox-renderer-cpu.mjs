// SPDX-License-Identifier: 0BSD
// The guest worker runs in a Chromium renderer. Count CPU across its threads.
import { workerSchedChange, workerSchedSample } from './firefox-worker-sched.mjs';
import { boxCpuChange } from './firefox-box-cpu.mjs';

export async function rendererSample(session, page, sampleBox, scheduler) {
  const askedAt = await page.evaluate('performance.now()');
  const {processInfo} = await session.send('SystemInfo.getProcessInfo');
  const box = sampleBox?.(processInfo);
  const worker = scheduler && await workerSchedSample(scheduler);
  const receivedAt = await page.evaluate('performance.now()');
  const renderers = new Map();
  for (const {id, type, cpuTime} of processInfo) {
    if (type !== 'renderer') continue;
    if (!Number.isSafeInteger(id) || id <= 0 || renderers.has(id) ||
        !Number.isFinite(cpuTime) || cpuTime < 0) throw Error('invalid renderer CPU sample');
    renderers.set(id, cpuTime);
  }
  if (!renderers.size) throw Error('missing renderer CPU sample');
  return {askedAt, receivedAt, renderers, box, worker};
}

export function rendererInterval(before, after, start, end) {
  if (!(before.askedAt <= before.receivedAt && before.receivedAt <= after.askedAt &&
        after.askedAt <= after.receivedAt && start < end)) throw Error('invalid CPU sample interval');
  let seconds = 0;
  let changed = before.renderers.size !== after.renderers.size;
  for (const [id, cpu] of after.renderers) {
    const prior = before.renderers.get(id);
    if (prior === undefined) changed = true;
    else if (cpu < prior) throw Error('renderer CPU time decreased');
    else seconds += cpu - prior;
  }
  if (Boolean(before.box) !== Boolean(after.box)) throw Error('missing cgroup CPU sample');
  if (Boolean(before.worker) !== Boolean(after.worker)) throw Error('missing VM thread sample');
  return {...(before.worker && {workerSched: workerSchedChange(before.worker, after.worker)}),
    ...(before.box && {boxCpu: boxCpuChange(before.box, after.box)}), elapsedMs: end - start, rendererCpuMs: changed ? null : Math.round(seconds * 1000),
    changed, beforeRenderers: before.renderers.size, afterRenderers: after.renderers.size,
    startOffsetMs: [before.askedAt - start, before.receivedAt - start],
    endOffsetMs: [after.askedAt - end, after.receivedAt - end]};
}

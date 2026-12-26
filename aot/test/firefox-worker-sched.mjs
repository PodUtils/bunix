// SPDX-License-Identifier: 0BSD
// Read the Linux scheduler counters of the thread that runs the VM.
import { randomUUID } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';

export function vmWorker(page) {
  const workers = page.workers().filter(w => new URL(w.url()).pathname.endsWith('/vm-worker.js'));
  if (workers.length !== 1) throw Error('expected one VM worker in the Firefox tab');
  return workers[0];
}

export async function openWorkerSched(session, worker, verifyGroup = false) {
  const mark = 'firefox-vm-' + randomUUID();
  const matches = new Set();
  function collect({value}) {
    for (const {name, cat, pid, tid} of value) {
      if (name !== mark || !cat?.split(',').includes('blink.user_timing')) continue;
      if ([pid, tid].every(n => Number.isSafeInteger(n) && n > 0)) {
        matches.add('/proc/' + pid + '/task/' + tid + '/schedstat');
      }
    }
  }
  let complete;
  const stopped = new Promise(resolve => { complete = resolve; });
  session.on('Tracing.dataCollected', collect);
  session.on('Tracing.tracingComplete', complete);
  let timeout;
  try {
    await session.send('Tracing.start', {categories: 'blink.user_timing', transferMode: 'ReportEvents'});
    try {
      await worker.evaluate(name => { performance.mark(name); performance.clearMarks(name); }, mark);
    } finally {
      await session.send('Tracing.end');
    }
    await Promise.race([stopped, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error('worker trace did not finish')), 15000);
    })]);
  } finally {
    clearTimeout(timeout);
    session.off('Tracing.tracingComplete', complete);
    session.off('Tracing.dataCollected', collect);
  }
  if (matches.size !== 1) throw Error('expected one marked VM thread, found ' + matches.size);
  // Keep the open file across the click. A reused thread ID must not switch the sample.
  const [path] = matches;
  if (verifyGroup) {
    const task = path.slice(0, path.lastIndexOf('/'));
    const [worker, bench] = await Promise.all([
      readFile(task + '/cgroup', 'utf8'), readFile('/proc/self/cgroup', 'utf8'),
    ]);
    if (worker !== bench) throw Error('the VM worker and benchmark have different cgroups');
  }
  return open(path, 'r');
}

export async function workerSchedSample(file) {
  const buffer = Buffer.alloc(128);
  const {bytesRead} = await file.read(buffer, 0, buffer.length, 0);
  const text = buffer.toString('ascii', 0, bytesRead);
  if (!/^\d+ \d+ \d+\n$/.test(text)) throw Error('missing VM thread scheduler counters');
  const [running, waiting, slices] = text.trim().split(' ').map(Number);
  if (![running, waiting, slices].every(Number.isSafeInteger) || !slices) throw Error('invalid VM thread scheduler counters');
  return {running, waiting, slices};
}

export function workerSchedChange(a, b) {
  const running = b.running - a.running, waiting = b.waiting - a.waiting, slices = b.slices - a.slices;
  if (Math.min(running, waiting, slices) < 0) throw Error('VM thread scheduler counter decreased');
  return {runningMs: running / 1e6, runQueueMs: waiting / 1e6, slices};
}

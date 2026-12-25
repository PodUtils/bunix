// SPDX-License-Identifier: 0BSD
// Bundle this entry only for the diagnostic site. The release uses app/src/vm-worker.ts.
import { CachedImage } from '../../mem/src/image.ts';
import { observeDataDisk } from './firefox-data-io.mjs';
import { Vm } from '../../mem/src/vm.ts';
import '../../app/src/vm-worker.ts';

// Several reads can wait at the same time. Count that interval once.
let waiting = 0, since = 0, waitedMs = 0;
const byImage = new WeakMap();
const read = CachedImage.prototype.read;
CachedImage.prototype.read = function (off, views) {
  let sample = byImage.get(this);
  if (!sample) {
    sample = {calls: 0, syncMs: 0};
    byImage.set(this, sample);
  }
  sample.calls++;
  const start = performance.now();
  const pending = read.call(this, off, views);
  sample.syncMs += performance.now() - start;
  if (!pending) return;
  if (waiting++ === 0) since = performance.now();
  return pending.finally(() => {
    if (--waiting === 0) waitedMs += performance.now() - since;
  });
};

const diskCounters = new WeakMap();
const startVm = Vm.start;
Vm.start = async function (cfg, port, log, output, hooks) {
  if (!hooks?.openData) return startVm.call(this, cfg, port, log, output, hooks);
  let sample;
  const vm = await startVm.call(this, cfg, port, log, output, {...hooks,
    async openData(...args) {
      const disk = await hooks.openData(...args);
      sample = observeDataDisk(disk);
      return disk;
    },
  });
  if (sample) diskCounters.set(vm, sample);
  return vm;
};

const stats = Vm.prototype.stats;
Vm.prototype.stats = function () {
  const base = stats.call(this);
  const {jit, packs, idleMs, idleFrom} = this.kernel.stats();
  // The SDK adds an ongoing CPU 0 wait to its total when that wait ends.
  const kernelIdleMs = idleMs + (idleFrom ? performance.now() - idleFrom : 0);
  const firefoxImages = this.images.map(im => {
    const {diskBytes, netBytes, ramHits} = im.stats();
    const sample = byImage.get(im);
    return {digest: im.store.id.sha256, calls: sample?.calls ?? 0, syncMs: sample?.syncMs ?? 0,
      diskBytes, netBytes, ramBytesRead: ramHits};
  });
  return {...base, firefoxImages, firefox: {
    ...diskCounters.get(this)?.(),
    jitCompileMs: jit.compileMs, jitCompiled: jit.compiled, packInsns: packs.insns,
    packActive: packs.active, packErrors: packs.errors.length, kernelIdleMs, imageReadPendingMs: waitedMs + (waiting ? performance.now() - since : 0),
  }};
};

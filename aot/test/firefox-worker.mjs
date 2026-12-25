// SPDX-License-Identifier: 0BSD
// Bundle this entry only for the diagnostic site. The release uses app/src/vm-worker.ts.
import { CachedImage } from '../../mem/src/image.ts';
import { Vm } from '../../mem/src/vm.ts';
import '../../app/src/vm-worker.ts';

// Several reads can wait at the same time. Count that interval once.
let waiting = 0, since = 0, waitedMs = 0;
const read = CachedImage.prototype.read;
CachedImage.prototype.read = function (off, views) {
  const pending = read.call(this, off, views);
  if (!pending) return;
  if (waiting++ === 0) since = performance.now();
  return pending.finally(() => {
    if (--waiting === 0) waitedMs += performance.now() - since;
  });
};

const stats = Vm.prototype.stats;
Vm.prototype.stats = function () {
  const base = stats.call(this);
  const {jit, packs} = this.kernel.stats();
  return {...base, firefox: {
    jitCompileMs: jit.compileMs, jitCompiled: jit.compiled, packInsns: packs.insns,
    packActive: packs.active, imageReadPendingMs: waitedMs + (waiting ? performance.now() - since : 0),
  }};
};

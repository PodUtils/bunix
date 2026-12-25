// SPDX-License-Identifier: 0BSD
// Measure requests at the writable guest disk of a diagnostic worker.
export function observeDataDisk(disk, now = () => performance.now()) {
  let active = 0, start = 0, elapsed = 0;
  const requests = {dataReadBytes: 0, dataWriteBytes: 0, dataFlushes: 0};

  function finish() {
    if (--active === 0) elapsed += now() - start;
  }

  for (const [method, counter] of [['read', 'dataReadBytes'], ['write', 'dataWriteBytes'], ['flush', 'dataFlushes']]) {
    const original = disk[method];
    disk[method] = function (...args) {
      requests[counter] += method === 'flush' ? 1 : args[1].reduce((n, view) => n + view.byteLength, 0);
      if (active++ === 0) start = now();
      // Keep synchronous requests synchronous, including errors.
      try {
        const pending = original.apply(this, args);
        if (pending) return pending.finally(finish);
      } catch (error) {
        finish();
        throw error;
      }
      finish();
    };
  }

  return () => ({...requests, dataBusyMs: elapsed + (active ? now() - start : 0)});
}

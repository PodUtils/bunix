// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { observeDataDisk } from './firefox-data-io.mjs';

let clock = 0;
const flush = Promise.withResolvers();
const write = Promise.withResolvers();
const fault = Error('disk fault');
const disk = {
  read(offset) {
    assert.equal(this, disk);
    clock += 2;
    if (offset) throw fault;
  },
  write() { return write.promise; },
  flush() { return flush.promise; },
};
const sample = observeDataDisk(disk, () => clock);
const views = [new Uint8Array(5), new Uint8Array(7)];
assert.equal(disk.read(0, views), undefined);
assert.throws(() => disk.read(1, views), e => e === fault);
clock = 10;
const writing = disk.write(0, views);
clock = 13;
const flushing = disk.flush();
clock = 15;
assert.equal(sample().dataBusyMs, 9);
write.resolve();
await writing;
clock = 18;
flush.reject(fault);
await assert.rejects(flushing, e => e === fault);
clock = 55;
assert.deepEqual(sample(), {dataReadBytes: 24, dataWriteBytes: 12, dataFlushes: 1, dataBusyMs: 12});
console.log('Counted requested bytes and one flush. Overlapping requests took one interval. Both errors reached the caller.');

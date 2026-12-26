// SPDX-License-Identifier: 0BSD
// The diagnostic worker counts successful writable-disk block decompressions.
import { Codec } from '../../disk/src/codec.ts';

const unpack = Codec.prototype.decompress;
const totals = {diskUnpackCalls: 0, diskPackedBytes: 0, diskUnpackedBytes: 0, diskUnpackMs: 0};
Codec.prototype.decompress = function (src, compressed, dst, length) {
  const start = performance.now();
  const ok = unpack.call(this, src, compressed, dst, length);
  if (ok) {
    totals.diskUnpackMs += performance.now() - start;
    totals.diskUnpackCalls++;
    totals.diskPackedBytes += compressed;
    totals.diskUnpackedBytes += length;
  }
  return ok;
};

export const diskUnpackStats = () => ({...totals});

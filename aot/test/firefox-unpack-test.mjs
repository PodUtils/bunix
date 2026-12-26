// SPDX-License-Identifier: 0BSD
import assert from 'node:assert/strict';
import { Codec } from '../../disk/src/codec.ts';
import { diskUnpackStats } from './firefox-unpack.mjs';

const codec = new Codec([4096, 8192, 4096]);
const [source, packed, output] = codec.buffers;
codec.u8.fill(42, source, source + 4096);
const len = codec.compress(source, 4096, packed, 8192);
assert.ok(len > 0 && len < 4096);
assert.equal(codec.decompress(packed, len, output, 4096), true);
assert.deepEqual(codec.u8.slice(output, output + 4096), codec.u8.slice(source, source + 4096));
const sample = diskUnpackStats();
assert.equal(sample.diskUnpackCalls, 1);
assert.equal(sample.diskPackedBytes, len);
assert.equal(sample.diskUnpackedBytes, 4096);
assert.ok(Number.isFinite(sample.diskUnpackMs) && sample.diskUnpackMs >= 0);
assert.equal(codec.decompress(packed, len, output, 4095), false);
assert.deepEqual(diskUnpackStats(), sample);
console.log('A compressed disk block restored 4096 bytes. A failed read did not count.');

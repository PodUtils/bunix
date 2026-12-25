// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { FlushedRanges } from "./review/flushed-ranges.ts";

test("the seal can witness only bytes covered by a completed flush", () => {
	const ranges = new FlushedRanges();
	ranges.change(0, 512);
	const busy = ranges.beginFlush();
	ranges.settled();
	ranges.flushed(busy);
	assert.equal(ranges.covers(0), false);
	const first = ranges.beginFlush();
	assert.equal(ranges.covers(0), false);
	ranges.change(256, 256);
	ranges.flushed(first);
	assert.equal(ranges.covers(255), true);
	assert.equal(ranges.covers(256), false);
	assert.equal(ranges.covers(511), false);
	assert.equal(ranges.covers(512), true);
	ranges.settled();
	const second = ranges.beginFlush();
	ranges.change(512, 1024);
	ranges.settled();
	ranges.flushed(second);
	ranges.flushed(first);
	assert.equal(ranges.covers(256), true);
	assert.equal(ranges.covers(512), false);
});

test("a flush with an incomplete list of later changes supplies no witness", () => {
	const ranges = new FlushedRanges(), early = ranges.beginFlush();
	for (let i = 0; i < 4097; i++) {
		ranges.change(i, 1);
		ranges.settled();
	}
	ranges.flushed(early);
	assert.equal(ranges.covers(0), false);
	ranges.flushed(ranges.beginFlush());
	assert.equal(ranges.covers(0), true);
});

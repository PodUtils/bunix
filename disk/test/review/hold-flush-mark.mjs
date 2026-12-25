// SPDX-License-Identifier: 0BSD
// BlockDevice.flushSeq counts issued flushes. A waiter registered after
// submission needs a later request, even if the first is still on hold.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { ModelDir } from "../model.ts";

for (const held of [false, true]) test(`a flush issued before the mark cannot satisfy it, hold ${held}`, async t => {
	const files = new ModelDir(), d = await SegDisk.open(files.mount(), { create: true, batch: 2, waitMs: 0 });
	await d.format({ size: 65536, segment: 262144 });
	const v = new SegDevice(d);
	try {
		if (held) v.hold.begin();
		const first = v.flush();
		const mark = v.flushSeq;
		let notified = false;
		const next = v.whenFlushed(mark).then(() => { notified = true; });
		v.hold.end();
		await first;
		await turn();
		const early = notified;
		await v.flush();
		await next;
		t.diagnostic(`mark after first submission ${mark}, notified before second submission ${early}`);
		assert.equal(early, false, "a flush already submitted satisfied the wait for a later flush");
		assert.equal(mark, 1, "count the guest request when it is issued");
	} finally {
		v.close();
	}
});

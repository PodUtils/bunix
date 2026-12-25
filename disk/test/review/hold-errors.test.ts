// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backend } from "../../src/backend.ts";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { BLOCK, changesIn, dataOf, History } from "../history.ts";
import { ModelDir } from "../model.ts";
import { random } from "../random.ts";

const opts = { waitMs: 0, batch: 2 };
const blocks = 16;

async function trial(files: Record<string, Uint8Array>, failAt: number, after: boolean) {
	const dir = new ModelDir(), calls: string[] = [];
	dir.load(files);
	const raw = dir.mount(), failure = new Error("drive error");
	let armed = false, fired = false;
	const call = <T>(label: string, fn: () => T): T => {
		if (!armed) return fn();
		const hit = calls.push(label) === failAt;
		if (hit) fired = true;
		if (hit && !after) throw failure;
		const value = fn();
		if (hit) throw failure;
		return value;
	};
	const be: Backend = {
		...raw,
		async open(name, create) {
			const f = await raw.open(name, create);
			return {
				...f,
				write: (buf, o) => call(`${name} write`, () => f.write(buf, o)),
				flush: () => call(`${name} flush`, () => f.flush()),
				truncate: n => call(`${name} truncate`, () => f.truncate(n)),
			};
		},
	};
	const disk = await SegDisk.open(be, opts), v = new SegDevice(disk);
	const h = new History(blocks);
	h.flushed = h.change(0, blocks, false);
	armed = true;
	v.hold.begin(0);
	v.hold.locked = true;
	const data = (b: number) => dataOf(h.change(b, 1, false), b, 1);
	const pending = Promise.allSettled([v.write(0, [data(0)]), v.flush()]);
	v.hold.end();
	assert.equal(calls.length, 0);
	v.hold.locked = false;
	const results = await pending;
	for (const result of results) if (result.status === "rejected") assert.equal(result.reason, failure);
	try {
		// Each of these flushes starts after its write completed.
		await v.flush();
		h.flushed = h.op;
		for (const b of [1, 0]) {
			await v.write(b * BLOCK, [data(b)]);
			await v.flush();
			h.flushed = h.op;
		}
	} catch (e) {
		assert.equal(e, failure);
	}
	armed = false;
	if (Number.isFinite(failAt)) {
		assert.ok(fired);
		assert.equal(disk.failed, failure, `host call ${failAt}: ${calls[failAt - 1]}`);
		await assert.rejects(async () => v.write(0, [new Uint8Array(BLOCK)]), e => e === failure);
		await assert.rejects(async () => v.flush(), e => e === failure);
	} else {
		assert.ok(results.every(r => r.status === "fulfilled"));
		assert.equal(disk.failed, null);
	}
	dir.powerCut(random(3001 + (Number.isFinite(failAt) ? failAt : 0)));
	v.close();
	const again = await SegDisk.open(dir.mount(), opts);
	try {
		const bytes = new Uint8Array(blocks * BLOCK);
		await again.read(0, [bytes]);
		assert.equal(h.check(changesIn(bytes), true), null, `host call ${failAt}, after ${after}`);
	} finally {
		again.close();
	}
	return calls;
}

test("a drive error during release reaches the guest and preserves earlier flushes", async t => {
	const dir = new ModelDir();
	const d = await SegDisk.open(dir.mount(), { ...opts, create: true });
	await d.format({ size: blocks * BLOCK, segment: 262144 });
	await d.write(0, [dataOf(1, 0, blocks)]);
	await d.stop();
	const files = dir.dump(), calls = await trial(files, Infinity, false);
	assert.ok(calls.some(s => s.endsWith("write")));
	assert.ok(calls.some(s => s.endsWith("flush")));
	for (let i = 1; i <= calls.length; i++) {
		await trial(files, i, false);
		await trial(files, i, true);
	}
	t.diagnostic(`${2 * calls.length} drive errors, before and after host operations`);
});

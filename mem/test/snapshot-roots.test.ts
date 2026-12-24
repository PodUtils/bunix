// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { Codec, PAGE } from "../src/codec.ts";
import { collectDiskPoints } from "../src/disk-points.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { SLOT } from "../src/snaphead.ts";
import { codecWasm, MemDir } from "./util.ts";

const wasm = codecWasm();
const meta = (point: string) => ({ version: 2, disks: [{ identity: "data", gen: 1, point }] });
const open = (dir: MemDir) => SnapFile.open(dir, new Codec(wasm));

test("collection keeps both RAM slots and the other file under the publication lock", async t => {
	const dir = new MemDir(), bytes = new Uint8Array(PAGE).fill(4);
	const first = await open(dir);
	await first.save(bytes, undefined, meta("old-file"));
	await first.prove(first.current);
	await first.close();
	const snap = await open(dir);
	t.after(() => snap.close());
	await snap.save(bytes, undefined, meta("previous"));
	await snap.save(bytes, undefined, meta("new"), { quick: true });
	const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
	const collect = snap.collectPoints(async roots => {
		assert.deepEqual([...roots].sort(), ["new", "old-file", "previous"]);
		entered.resolve();
		await finish.promise;
	});
	await Promise.race([entered.promise, collect.then(() => assert.fail("no scan"))]);
	let changed = false;
	const next = snap.save(bytes, undefined, meta("later")).then(() => { changed = true; });
	await turn();
	assert.equal(changed, false);
	finish.resolve();
	await Promise.all([collect, next]);
});

for (const fault of ["foreign", "torn", "metadata", "barrier", "read"]) {
	test("a failed root scan keeps disk points on " + fault, async t => {
		const dir = new MemDir();
		if (fault === "barrier") dir.syncNames = async () => { throw new Error("names"); };
		const snap = await open(dir);
		t.after(() => snap.close());
		await snap.save(new Uint8Array(PAGE).fill(3), undefined, meta("point"));
		if (fault !== "barrier") await snap.prove(snap.current);
		const bytes = dir.bytes(FILES[0]);
		if (fault === "foreign") bytes[0] = 1;
		if (fault === "torn") bytes[2000]! ^= 1;
		if (fault === "metadata") bytes[bytes.length - 1]! ^= 1;
		if (fault === "read") {
			// Leave a header prefix that the normal fallback reader would ignore.
			const f = dir.files.get(FILES[0])!;
			f.now.apply({ at: SLOT + 7, data: null });
		}
		let calls = 0;
		await collectDiskPoints(snap, [{ collectSnapshotPoints: async () => { calls++; } }], () => {});
		assert.equal(calls, 0);
	});
}

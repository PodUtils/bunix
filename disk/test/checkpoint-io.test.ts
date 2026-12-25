// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../src/device.ts";
import { SegDisk } from "../src/disk.ts";
import { exportDisk, importDisk } from "../src/image.ts";
import { BLOCK } from "./history.ts";
import { ModelDir } from "./model.ts";

test("a read error after the checkpoint body permits foreground writes", async t => {
	const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { create: true });
	t.after(() => d.close());
	await d.format({ size: 32 * BLOCK });
	await d.write(0, [new Uint8Array(BLOCK).fill(3)]);
	await d.flush();
	await d.keeper.checkpoint();
	const f = d.keeper.files.ckpts[1 - d.keeper.ckpt.slot]!;
	// The unused end remains when a checkpoint shrinks by less than one MiB.
	f.truncate(16384);
	const read = f.read.bind(f);
	let reads = 0;
	f.read = (buf, { at }) => {
		if (at >= 8192) throw new Error("unreadable unused checkpoint sector");
		if (at === BLOCK) reads++;
		return read(buf.subarray(0, 8192 - at), { at });
	};
	d.store.sinceCkpt = 64 * 1048576;
	const expected = new Uint8Array(BLOCK).fill(4);
	await d.write(0, [expected]);
	await d.write(BLOCK, [expected]);
	await d.flush();
	assert.ok(reads);
	dir.kill();
	d.close();
	const reopened = await SegDisk.open(dir.mount());
	t.after(() => reopened.close());
	const got = new Uint8Array(2 * BLOCK);
	await reopened.read(0, [got]);
	assert.ok(got.every(x => x === 4));
});

for (const fault of ["healthy", "older", "short", "older body"]) test("the export checks its private copy: " + fault, async t => {
	const d = await SegDisk.open(new ModelDir().mount(), { create: true });
	t.after(() => d.close());
	await d.format({ size: 32 * BLOCK });
	await d.write(0, [new Uint8Array(BLOCK).fill(1)]);
	await d.flush();
	await d.write(0, [new Uint8Array(BLOCK).fill(2)]);
	await d.flush();
	await d.keeper.checkpoint();
	const f = d.keeper.files.ckpts[d.keeper.ckpt.slot]!;
	const older = new Uint8Array(d.keeper.ckpt.size);
	assert.equal(f.read(older, { at: 0 }), older.length);
	await d.keeper.checkpoint();
	await d.write(0, [new Uint8Array(BLOCK).fill(3)]);
	await d.flush();
	await d.write(0, [new Uint8Array(BLOCK).fill(4)]);
	await d.flush();
	const read = f.read.bind(f);
	let injected = false;
	f.read = (buf, p) => {
		if (p.at === 0 && buf.length > BLOCK) {
			assert.equal(buf.length, older.length);
			injected = true;
			if (fault === "older") { buf.set(older); return buf.length; }
			if (fault === "short") return 0;
			if (fault === "older body") {
				const n = read(buf, p);
				buf.set(older.subarray(BLOCK), BLOCK);
				return n;
			}
		}
		return read(buf, p);
	};
	const copy = await SegDisk.open(new ModelDir().mount(), { create: true });
	t.after(() => copy.close());
	const backup = exportDisk(d);
	if (fault === "healthy") {
		await importDisk(copy, backup);
		const got = new Uint8Array(BLOCK);
		await copy.read(0, [got]);
		assert.ok(got.every(x => x === 4));
	} else {
		const reader = backup.getReader();
		await assert.rejects(reader.read(), { name: "CorruptDiskError" });
	}
	assert.ok(injected);
	assert.equal(d.keeper.holds, 0);
	const source = new Uint8Array(BLOCK);
	await d.read(0, [source]);
	assert.ok(source.every(x => x === 4));
});

for (const faults of [0, 1, Infinity]) test("idle checkpoint retries after " + faults + " bad reads", async t => {
	let errors = 0, elapsed = 0, badReads = faults;
	const writes: number[] = [];
	const d = await SegDisk.open(new ModelDir().mount(), {
		create: true, onEvent(e) { if (e.type === "error") errors++; },
	});
	await d.format({ size: 32 * BLOCK });
	await d.write(0, [new Uint8Array(BLOCK).fill(1)]);
	await d.flush();
	await d.write(0, [new Uint8Array(BLOCK).fill(2)]);
	await d.flush();
	await d.keeper.checkpoint();
	d.store.sinceCkpt = 64 * 1048576;
	const f = d.keeper.files.ckpts[1 - d.keeper.ckpt.slot]!;
	const write = f.write.bind(f), read = f.read.bind(f);
	f.write = (buf, p) => {
		if (p.at === BLOCK) writes.push(elapsed);
		return write(buf, p);
	};
	f.read = (buf, p) => {
		const n = read(buf, p);
		if (p.at === BLOCK && badReads > 0 && n) {
			buf[0]! ^= 1;
			badReads--;
		}
		return n;
	};
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const device = new SegDevice(d);
	t.after(() => device.close());
	async function advance(ms: number) {
		for (let left = ms; left > 0; left -= 50) {
			elapsed += 50;
			t.mock.timers.tick(50);
			await new Promise<void>(done => setImmediate(done));
		}
	}
	await advance(3000);
	assert.equal(writes.length, faults ? 2 : 1);
	if (faults) assert.ok(writes[1]! - writes[0]! >= 300, "retry ran without a delay");
	assert.equal(errors, Math.min(2, faults));
	assert.equal(d.store.sinceCkpt === 0, faults !== Infinity);
	if (faults === Infinity) {
		badReads = 0;
		await device.read(0, [new Uint8Array(BLOCK)]);
		await advance(3000);
		assert.equal(writes.length, 3);
		assert.equal(d.store.sinceCkpt, 0);
	}
});

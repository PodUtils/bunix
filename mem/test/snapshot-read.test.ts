// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Codec, FRAME_HEAD, PAGE } from "../src/codec.ts";
import { CodedError } from "../src/codes.ts";
import { checkRestoreRead } from "../src/vm-error.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { DATA } from "../src/snaphead.ts";
import { codecWasm, MemDir } from "./util.ts";

const wasm = codecWasm();
for (const fault of ["slot", "metadata", "frame", "size"]) {
	test("a failed " + fault + " read keeps the published save", async t => {
		const dir = new MemDir(), open = () => SnapFile.open(dir, new Codec(wasm));
		const bytes = new Uint8Array(PAGE).fill(42);
		const writer = await open();
		await writer.save(bytes, undefined, "published");
		await writer.prove(writer.current);
		await writer.close();
		const original = dir.bytes(FILES[0]).slice();
		const real = dir.open.bind(dir);
		let stalled = true, hits = 0;
		dir.open = async (...args) => {
			const file = await real(...args), read = file.read.bind(file);
			if (fault === "size" && args[0] === FILES[0]) {
				const size = file.getSize.bind(file);
				file.getSize = () => {
					if (!stalled) return size();
					hits++;
					throw new DOMException("file size unavailable", "NotReadableError");
				};
			}
			file.read = (buf, opts) => {
				const at = opts.at;
				if (stalled && args[0] === FILES[0] &&
					(fault === "slot" ? at < DATA : fault === "metadata" ? at > DATA : fault === "frame" && at === DATA)) {
					hits++;
					return 0;
				}
				return read(buf, opts);
			};
			return file;
		};
		let error: unknown;
		try {
			const snap = await open();
			try {
				if (snap.present) await snap.prove(snap.current);
				else {
					// A worker that found no save can start cold. Stop its first replacement.
					dir.full = true;
					await snap.save(new Uint8Array(PAGE), undefined, "replacement");
				}
			} finally { await snap.close(); }
		} catch (e) { error = e; }
		stalled = false;
		assert.ok(hits > 0);
		const again = await open();
		t.after(() => again.close());
		assert.equal(again.meta(), "published");
		assert.deepEqual(dir.bytes(FILES[0]), original);
		await again.verify();
		assert.ok(error instanceof CodedError);
		assert.equal(error.code, "disk-failed");
	});
}

test("an SDK boot error retains the storage error from load", async () => {
	const failure = new CodedError("disk-failed", "read");
	const wrap = (cause: Error) => Object.assign(new Error("boot", { cause }), { name: "BootError" });
	for (const error of [failure, wrap(failure)]) assert.throws(() => checkRestoreRead(error), e => e === failure);
	checkRestoreRead(wrap(new CodedError("snapshot-damaged", "frame")));
});

test("a failed rescan keeps the previous RAM file through a full-drive retry", async t => {
	const dir = new MemDir(), bytes = new Uint8Array(PAGE).fill(17);
	const real = dir.open.bind(dir);
	let stalled = false;
	dir.open = async (...args) => {
		const file = await real(...args), read = file.read.bind(file);
		file.read = (buf, opts) => stalled && args[0] === FILES[0] ? 0 : read(buf, opts);
		return file;
	};
	const open = () => SnapFile.open(dir, new Codec(wasm));
	const writer = await open();
	await writer.save(bytes, undefined, "previous");
	await writer.prove(writer.current);
	await writer.save(new Uint8Array(2 * PAGE), undefined, "rejected");
	stalled = true;
	await assert.rejects(writer.reject(), { code: "disk-failed" });
	await assert.rejects(writer.save(bytes, undefined, "retry"), { code: "disk-failed" });
	stalled = false;
	dir.full = true;
	await assert.rejects(writer.save(bytes, undefined, "replacement"), { name: "QuotaExceededError" });
	await writer.close();

	dir.crash();
	const restored = await open();
	t.after(() => restored.close());
	assert.equal(restored.meta(), "previous");
	const memory = new Uint8Array(PAGE);
	await restored.load(memory, 0);
	assert.deepEqual(memory, bytes);
});

test("a stalled read of the other head stops rejection and keeps its RAM", async t => {
	const dir = new MemDir(), names = Promise.withResolvers<void>();
	dir.syncNames = () => names.promise;
	const openFile = dir.open.bind(dir);
	let stall = false, stopped = 0;
	dir.open = async (...args) => {
		const file = await openFile(...args), read = file.read.bind(file);
		file.read = (dst, opts) => {
			if (stall && opts.at === DATA) { stopped++; return 0; }
			return read(dst, opts);
		};
		return file;
	};
	const writer = await SnapFile.open(dir, new Codec(wasm));
	const bytes = new Uint8Array(PAGE).fill(29);
	await writer.save(bytes, undefined, "pair");
	names.resolve();
	await writer.prove(writer.current);
	await writer.close();

	const snap = await SnapFile.open(dir, new Codec(wasm));
	t.after(() => snap.close());
	const id = snap.current;
	stall = true;
	await assert.rejects(snap.reject(id), { code: "disk-failed" });
	assert.ok(stopped > 0);
	stall = false;
	assert.equal(snap.current, id);
	const dst = new Uint8Array(PAGE);
	await snap.load(dst, 0);
	assert.deepEqual(dst, bytes);
});

for (const [operation, address] of [["load", DATA], ["prove", DATA + FRAME_HEAD]] as const) {
	test("one inconsistent frame read during " + operation + " keeps the only save", async t => {
		const dir = new MemDir(), original = dir.open.bind(dir);
		let flip = false;
		dir.open = async (...args) => {
			const file = await original(...args), read = file.read.bind(file);
			file.read = (dst, pos) => {
				const count = read(dst, pos);
				if (flip && count && pos.at === address) {
					flip = false;
					dst[0]! ^= 1;
				}
				return count;
			};
			return file;
		};
		const snap = await SnapFile.open(dir, new Codec(wasm));
		const page = new Uint8Array(PAGE).fill(37);
		await snap.save(page, undefined, "only save");
		await snap.prove(snap.current);
		flip = true;
		if (operation === "prove") await snap.prove(snap.current);
		else {
			const loaded = new Uint8Array(PAGE);
			await snap.load(loaded, 0);
			assert.deepEqual(loaded, page);
		}
		assert.equal(flip, false);
		await snap.close();
		dir.crash();
		const next = await SnapFile.open(dir, new Codec(wasm));
		t.after(() => next.close());
		assert.equal(next.meta(), "only save");
		const restored = new Uint8Array(PAGE);
		await next.load(restored, 0);
		assert.deepEqual(restored, page);
	});
}

test("one bad metadata read keeps the previous save when the next save runs out of space", async t => {
	const dir = new MemDir(), open = () => SnapFile.open(dir, new Codec(wasm));
	const page = new Uint8Array(PAGE).fill(42);
	const writer = await open();
	await writer.save(page, undefined, "published");
	await writer.prove(writer.current);
	await writer.close();

	const original = dir.open.bind(dir);
	let injected = false;
	dir.open = async (...args) => {
		const file = await original(...args), read = file.read.bind(file);
		file.read = (dst, pos) => {
			const count = read(dst, pos);
			if (!injected && args[0] === FILES[0] && pos.at > DATA && count) {
				injected = true;
				dst[0]! ^= 1;
			}
			return count;
		};
		return file;
	};
	const next = await open();
	assert.equal(injected, true);
	dir.full = true;
	await assert.rejects(next.save(new Uint8Array(PAGE), undefined, "replacement"), { name: "QuotaExceededError" });
	await next.close();
	dir.crash();

	const restored = await open();
	t.after(() => restored.close());
	assert.equal(restored.meta(), "published");
	const loaded = new Uint8Array(PAGE);
	await restored.load(loaded, 0);
	assert.deepEqual(loaded, page);
});

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { CHUNK, ChunkStore } from "../../../mem/src/chunkstore.ts";
import type { Codec } from "../../../mem/src/codec.ts";
import type { FileDir } from "../../../mem/src/files.ts";
import { holdsAll, keepImage } from "../../src/image-store.ts";
import type { Named } from "../../src/release.ts";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest();
const position = (o: number | { at: number }) => typeof o === "number" ? o : o.at;

class MemoryDir {
	files = new Map<string, Uint8Array>();
	failEntry = false;

	async open(name: string) {
		const files = this.files;
		if (!files.has(name)) files.set(name, new Uint8Array(0));
		return {
			getSize: () => files.get(name)!.length,
			read(view: Uint8Array, o: number | { at: number }) {
				const at = position(o), src = files.get(name)!.subarray(at, at + view.length);
				view.set(src);
				return src.length;
			},
			write: (view: Uint8Array, o: number | { at: number }) => {
				const at = position(o);
				if (this.failEntry && name === "index" && at >= 8192) throw new Error("quota");
				const old = files.get(name)!, next = new Uint8Array(Math.max(old.length, at + view.length));
				next.set(old);
				next.set(view, at);
				files.set(name, next);
				return view.length;
			},
			truncate(n: number) {
				const next = new Uint8Array(n);
				next.set(files.get(name)!.subarray(0, n));
				files.set(name, next);
			},
			flush() {},
			close() {},
		};
	}
}

// ChunkStore needs raw, hash and hashRaw. Use the same deterministic 64-bit
// checksum for both hash calls. Codec format interoperability is outside this test.
function codec(): Codec {
	const raw = new Uint8Array(CHUNK);
	function hash(b: Uint8Array, seed = 0n) {
		const prefix = Buffer.alloc(8);
		prefix.writeBigUInt64LE(seed);
		return createHash("sha256").update(prefix).update(b).digest().readBigUInt64LE();
	}
	return { raw, hash, hashRaw: (length: number, seed: bigint) => hash(raw.subarray(0, length), seed) } as unknown as Codec;
}

const open = (d: MemoryDir, by = "") => ChunkStore.open(d as unknown as FileDir, codec(), { waitMs: 0, by });
const original = [new Uint8Array(CHUNK).fill(31), Uint8Array.of(41, 42, 43)];
const image = { sha256: sha(Buffer.concat(original)).toString("hex"), size: CHUNK + 3 };
const named = { digest: image.sha256, bytes: image.size, chunks: Buffer.concat(original.map(b => sha(b).subarray(0, 16))).toString("base64") } as Named;

// The order of files-worker.ts and files.ts. The disk and the change from
// making to ready are callbacks, so the test sees the boundary.
async function importCopy(dir: MemoryDir, input: Uint8Array[], disk: () => Promise<void>, made: () => void) {
	const s = await open(dir);
	try {
		assert.equal(await keepImage(new Blob(input as Uint8Array<ArrayBuffer>[]), named, s, true), true);
	} finally {
		s.close();
	}
	await disk();
	made();
}

test("a bad first chunk preserves the preceding image and its bytes across reopen", async () => {
	const dir = new MemoryDir(), old = await open(dir);
	try {
		await old.reset({ sha256: "1".repeat(64), size: 3 });
		old.codec.raw.set([8, 9, 10]);
		assert.ok(old.store(0));
		old.flush();
	} finally { old.close(); }
	await assert.rejects(importCopy(dir, [new Uint8Array(CHUNK), original[1]!], async () => assert.fail("disk"), () => assert.fail("made")), /chunk 0 of the image/);
	const after = await open(dir);
	try {
		assert.equal(after.id?.sha256, "1".repeat(64));
		assert.ok(after.load(0));
		assert.deepEqual([...after.codec.raw.subarray(0, 3)], [8, 9, 10]);
	} finally { after.close(); }
});

for (const failure of ["last chunk", "index write", "disk import"]) {
	test(`an interrupted import can retry after ${failure}`, async () => {
		const dir = new MemoryDir(), events: string[] = [];
		dir.failEntry = failure === "index write";
		const input = failure === "last chunk" ? [original[0]!, Uint8Array.of(0, 0, 0)] : original;
		const completeDisk = async () => { events.push("disk"); };
		const made = () => { events.push("ready"); };
		await assert.rejects(importCopy(dir, input, async () => {
			await completeDisk();
			if (failure === "disk import") throw new Error("disk import");
		}, made), new RegExp(({ "last chunk": "chunk 1 of the image", "index write": "cannot be kept", "disk import": "disk import" })[failure]!));
		assert.deepEqual(events, failure === "disk import" ? ["disk"] : []);
		dir.failEntry = false;
		const s = await open(dir);
		try {
			assert.equal(s.count, failure === "last chunk" ? 1 : failure === "index write" ? 0 : 2);
			if (s.count) {
				assert.ok(s.load(0));
				assert.deepEqual(s.codec.raw.subarray(0, CHUNK), original[0]);
			}
		} finally { s.close(); }
		events.length = 0;
		await importCopy(dir, original, completeDisk, made);
		assert.deepEqual(events, ["disk", "ready"]);
		const reopened = await open(dir);
		try {
			for (const [i, b] of original.entries()) {
				assert.ok(reopened.load(i));
				assert.deepEqual(reopened.codec.raw.subarray(0, b.length), b);
			}
		} finally { reopened.close(); }
	});
}

test("a foreign import reports a full drive before copying the disk when the name sync fails", async () => {
	let full = true;
	const dir = new class extends MemoryDir {
		async syncNames() {
			if (full) throw new DOMException("full", "QuotaExceededError");
		}
	}();
	const events: string[] = [], copy = () => importCopy(dir, original, async () => { events.push("disk"); }, () => { events.push("ready"); });
	await assert.rejects(copy(), { code: "disk-full" });
	assert.deepEqual(events, []);
	full = false;
	await copy();
	assert.deepEqual(events, ["disk", "ready"]);
});

test("an optional image keeps its quota error if the site is later unreachable", async () => {
	const dir = new class extends MemoryDir {
		async syncNames() { throw new DOMException("full", "QuotaExceededError"); }
	}(), store = await open(dir);
	try {
		const faults: string[] = [];
		const complete = await keepImage(new Blob(original), named, store, false, () => {}, (fault: { code: string }) => faults.push(fault.code));
		assert.equal(complete, false);
		assert.deepEqual(faults, ["disk-full"]);
	} finally { store.close(); }
});

test("the offline availability decision agrees with reading the stored image", async () => {
	const dir = new MemoryDir();
	await importCopy(dir, original, async () => {}, () => {});
	// Model a persisted index and a lost final data write.
	dir.files.set("chunks", dir.files.get("chunks")!.slice(0, CHUNK));
	const s = await open(dir);
	try {
		const available = holdsAll(s, named);
		const readable = original.every((b, i) => s.load(i) && Buffer.from(s.codec.raw.subarray(0, b.length)).equals(b));
		assert.equal(readable, false, "fixture must lose data");
		assert.equal(available, readable, "a disk-only import relies on this answer when offline");
	} finally { s.close(); }
});

for (const correct of [true, false]) test(`a whole-file import checks previously stored chunks when their bytes are ${correct ? "right" : "different"}`, async () => {
	const dir = new MemoryDir(), first = await open(dir);
	try {
		await first.reset(image);
		for (const [c, bytes] of original.entries()) {
			first.codec.raw.set(bytes);
			if (!correct) first.codec.raw[0]! ^= 1;
			assert.equal(first.store(c), true);
		}
		assert.equal(first.complete, true);
	} finally { first.close(); }

	const store = await open(dir, "publisher");
	try {
		const file = new Blob(original);
		assert.equal(await keepImage(file, named, store, true), true);
	} finally { store.close(); }
	const again = await open(dir, "publisher");
	try {
		assert.equal(holdsAll(again, named), true);
		for (const [c, bytes] of original.entries()) {
			assert.equal(again.load(c), true);
			assert.deepEqual(again.codec.raw.subarray(0, bytes.length), bytes);
		}
	} finally { again.close(); }
});

test("a kept chunk whose data is lost gets the good bytes of the file", async () => {
	const dir = new MemoryDir();
	await importCopy(dir, original, async () => {}, () => {});
	dir.files.set("chunks", dir.files.get("chunks")!.slice(0, CHUNK));
	await importCopy(dir, original, async () => {}, () => {});
	const s = await open(dir);
	try {
		assert.ok(holdsAll(s, named));
	} finally { s.close(); }
});

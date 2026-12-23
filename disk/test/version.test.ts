// SPDX-License-Identifier: 0BSD
// Old and new programs on the same disk. A program that does not know a part
// of a disk must not write one byte to it, and it must say so.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateRawSync } from "node:zlib";
import { SegDisk, type DiskOptions } from "../src/disk.ts";
import { CLUSTER, DATA, putRecord, segName } from "../src/format.ts";
import { Store } from "../src/log.ts";
import { ENCRYPTED, SLOT } from "../src/slots.ts";
import { encodeSuper, findSuper, type Super } from "../src/super.ts";
import { BLOCK, changesIn, dataOf } from "./history.ts";
import { ModelDir, PowerCut } from "./model.ts";
import { changeCkpt, changeSlot, damaged, recordOf, seqOf, slotOf } from "./patch.ts";
import { random } from "./random.ts";

const OPTS: DiskOptions = { batch: 3, waitMs: 0 };

/** The change number of each block. */
async function contents(d: SegDisk): Promise<number[]> {
	const all = new Uint8Array(d.size);
	await d.read(0, [all]);
	return Array.from(changesIn(all)).filter((_, i) => i % 8 === 0);
}

type Packed = Record<string, string | [number, string][] | null>;
const fixture = JSON.parse(readFileSync(new URL("fixtures/v1.json", import.meta.url), "utf8")) as { content: number[]; files: Packed; cases: { name: string; want: string; files: Packed }[] };
const inflate = (b: string) => new Uint8Array(inflateRawSync(Buffer.from(b, "base64")));
const base = Object.fromEntries(Object.entries(fixture.files).map(([n, b]) => [n, inflate(b as string)]));

/** The files of a case: a complete file, changes at some places of the usual file, or null for no file. */
function filesOf(change: Packed): Record<string, Uint8Array> {
	const out = { ...base };
	for (const [n, x] of Object.entries(change)) {
		if (x === null) delete out[n];
		else if (typeof x === "string") out[n] = inflate(x);
		else {
			out[n] = out[n]!.slice();
			for (const [at, b] of x) out[n].set(inflate(b), at);
		}
	}
	return out;
}

/** What an open says about the files. */
const ERRORS: Record<string, { name: string; state?: string }> = {
	unsupported: { name: "UnsupportedDiskError" }, damaged: { name: "CorruptDiskError" },
	partial: { name: "NoDiskError", state: "partial" }, absent: { name: "NoDiskError", state: "absent" },
};

test("the bytes of version 1, now and later", async (t) => {
	for (const { name, want, files } of fixture.cases) await t.test(`${name}: ${want}`, async () => {
		const dir = new ModelDir();
		dir.load(filesOf(files));
		if (want === "ok") {
			const d = await SegDisk.open(dir.mount(), OPTS);
			assert.deepEqual(await contents(d), fixture.content);
			await d.write(63 * BLOCK, [dataOf(99, 63, 1)]);
			await d.stop();
			assert.equal((await contents(await SegDisk.open(dir.mount(), OPTS)))[63], 99);
			return;
		}
		const before = dir.dump(), tries: DiskOptions[] = [OPTS];
		// Not even a caller that wants a new disk writes over these.
		if (want === "unsupported" || want === "damaged") tries.push({ ...OPTS, create: true });
		for (const o of tries) {
			await assert.rejects(SegDisk.open(dir.mount(), o), ERRORS[want]!);
			assert.equal(dir.changes, 0, `${dir.changes} calls that write`);
		}
		assert.deepEqual(dir.dump(), before);
		// All handles are closed: the newer program can start.
		const be = dir.mount();
		for (const n of await be.list()) (await be.open(n, false)).close();
	});
});

test("a feature to ignore, and unknown keys, stay on the disk", async () => {
	const dir = new ModelDir(), c = Store.codec(), at = c.buffers[2]!;
	dir.load(filesOf(fixture.cases.find((x) => x.name.startsWith("a feature to ignore"))!.files));
	const d = await SegDisk.open(dir.mount(), OPTS);
	await d.write(0, [dataOf(50, 0, 1)]);
	await d.stop();
	const found = findSuper(c, at, dir.dump().super!);
	assert.ok(found.state === "ok" && found.slot.ignore === 32);
	assert.deepEqual((found.slot as Super & { later: number[] }).later, [1, 2]);
});

test("an encrypted disk of a later program is refused by name, and not as damage", async () => {
	const dir = new ModelDir(), slot = slotOf(base.super!, 0);
	const both = [0, 1].map((i) => changeSlot(slot, { refuse: ENCRYPTED, seq: seqOf(slot) + 2 + i }));
	dir.load({ ...base, super: new Uint8Array(Buffer.concat(seqOf(slot) & 1 ? [both[1]!, both[0]!] : both)) });
	await assert.rejects(SegDisk.open(dir.mount(), OPTS), (e: Error) => e.name === "UnsupportedDiskError" && /encrypted/.test(e.message));
});

/** The encoders give the bytes that they always gave. */
test("the encoders of version 1", () => {
	const c = Store.codec(), at = c.buffers[2]!, hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
	const s: Super = {
		seq: 0x100000007, refuse: 0, ignore: 0, id: "11".repeat(16), machine: "m", uid: "22".repeat(16), size: 4096, segment: 131072, complete: true,
		gen: 3, parent: { id: "33".repeat(16), gen: 2 }, identity: "x", created: 1,
	};
	const slot = encodeSuper(c, at, s), text = `{"id":"${s.id}","machine":"m","uid":"${s.uid}","size":4096,"segment":131072,"complete":true,"gen":3,"parent":{"id":"${s.parent!.id}","gen":2},"identity":"x","created":1}`;
	assert.equal(new TextDecoder().decode(slot.subarray(64)).replace(/\0+$/, ""), text);
	assert.equal(hex(slot.subarray(0, 8)) + hex(slot.subarray(12, 64)), `${Buffer.from("SEGLOG\r\n").toString("hex")}0100000000000000000000000700000001000000${text.length.toString(16)}000000${"00".repeat(28)}`);
	assert.deepEqual(findSuper(c, at, slot), { state: "ok", both: false, slot: s });
	const second = encodeSuper(c, at, { ...s, seq: s.seq + 1 }), pair = (b: Uint8Array) => findSuper(c, at, new Uint8Array(Buffer.concat([slot, b])));
	assert.deepEqual(pair(second), { state: "ok", both: true, slot: { ...s, seq: s.seq + 1 } });
	const other = pair(encodeSuper(c, at, { ...s, seq: s.seq + 1, gen: 4 }));
	assert.ok(other.state === "ok" && !other.both && other.slot.gen === 4);
	const size = putRecord(c, at, { type: 2, codec: 0, epoch: 0x01020304, seq: 0x100000005, mask: 0, length: 0, where: 6, arg: 7 }, 9);
	assert.equal(size, 64);
	assert.equal(hex(c.u8.slice(at + 4, at + 32)), "534c0200040302010500000001000000000000000600000007000000");
});

/**
 * A made-up program of version 2 takes a disk of version 1. It follows the
 * rule: first both slots, each durable, then the new content.
 */
async function upgrade(dir: ModelDir, end: { seg: number; pos: number; seq: number; epoch: number; seed: number }, wrote: () => void): Promise<void> {
	const be = dir.mount(), f = await be.open("super", false), old = new Uint8Array(2 * SLOT);
	f.read(old, { at: 0 });
	const top = Math.max(seqOf(slotOf(old, 0)), seqOf(slotOf(old, 1)));
	for (const seq of [top + 1, top + 2]) {
		f.write(changeSlot(slotOf(old, 0), { version: 2, seq, text: "version 2" }), { at: (seq & 1) * SLOT });
		f.flush();
	}
	wrote();
	const seg = await be.open(segName(end.seg), false);
	// A larger record: a program of version 1 takes it for the end of the log, so only the slots keep it away.
	seg.write(recordOf({ type: DATA, codec: 0, epoch: end.epoch, seq: end.seq, length: CLUSTER + 512 }, end.seed), { at: end.pos });
	seg.flush();
	for (const n of ["ckpt-a", "ckpt-b"]) {
		const k = await be.open(n, false), b = new Uint8Array(k.getSize());
		k.read(b, { at: 0 });
		k.write(changeCkpt(b, end.seed, { version: 2 }), { at: 0 });
		k.flush();
	}
	seg.truncate(0);
	seg.flush();
}

test("an old program and a disk of version 2, after a crash at each call of the upgrade", async () => {
	const seen = { ok: 0, unsupported: 0 };
	for (let cut = 1, done = false; !done; cut++) for (let seed = 0; seed < 12; seed++) {
		const dir = new ModelDir(), d = await SegDisk.open(dir.mount(), { ...OPTS, create: true });
		await d.format({ size: 64 * BLOCK, segment: 131072 });
		for (let i = 1; i <= 25; i++) await d.write(i * BLOCK, [dataOf(i, i, 1)]);
		await d.flush();
		const want = await contents(d), { log, seq, epoch, seed: hash } = d.store, end = { seg: log.seg, pos: log.pos, seq, epoch, seed: hash };
		dir.kill();
		let wrote = false;
		dir.cutAt = dir.calls + cut;
		try {
			await upgrade(dir, end, () => { wrote = true; });
			done = true;
		} catch (e) {
			assert.ok(e instanceof PowerCut, String(e));
		}
		if (seed % 4) dir.powerCut(random(cut * 100 + seed));
		else dir.kill();
		dir.changes = 0;
		const before = dir.dump(), r = await SegDisk.open(dir.mount(), OPTS).catch((e: Error) => e);
		if (r instanceof SegDisk) {
			assert.equal(wrote, false, `cut ${cut}: the old program opened a disk that has parts of version 2`);
			assert.deepEqual(await contents(r), want);
			seen.ok++;
			continue;
		}
		assert.equal(r.name, "UnsupportedDiskError", `cut ${cut}: ${r.stack}`);
		assert.equal(dir.changes, 0);
		assert.deepEqual(dir.dump(), before);
		seen.unsupported++;
		if (!done) continue;
		// Later, the medium loses one slot: still no old state.
		for (const lost of [[100], [SLOT + 100]]) {
			const later = new ModelDir();
			later.load({ ...before, super: damaged(before.super!, ...lost) });
			await assert.rejects(SegDisk.open(later.mount(), OPTS), { name: "UnsupportedDiskError" });
			assert.equal(later.changes, 0);
		}
	}
	assert.ok(seen.ok > 20 && seen.unsupported > 20, JSON.stringify(seen));
});

// SPDX-License-Identifier: 0BSD
// The proof of the snapshot rule, by a model: a machine with a disk that has a
// generation number, random crashes, and a check that a resume happens only
// when the disk has exactly the contents that the machine had.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Codec, PAGE } from "../src/codec.ts";
import { readFull, writeFull, type SyncFile } from "../src/files.ts";
import { goodElsewhere, snapshotMatches, type DiskState, type GuardedDisk, type SnapMeta } from "../src/guard.ts";
import { SnapFile } from "../src/snapfile.ts";
import { codecWasm, Crash, MemDir, rng } from "./util.ts";

const wasm = codecWasm(), BLOCKS = 16, BLOCK = 512;

/** The smallest disk that does the three duties of guard.ts. `lazy` breaks duty 1, for the counter-test. */
class ModelDisk implements GuardedDisk {
	gen = 0;
	seq = 0;
	sealed = true;
	readonly data: SyncFile;
	readonly head: SyncFile;
	readonly lazy: boolean;
	constructor(data: SyncFile, head: SyncFile, lazy: boolean) {
		this.data = data;
		this.head = head;
		this.lazy = lazy;
		const b = new Uint8Array(24);
		for (const at of [0, 512]) {
			if (!readFull(head, b, at)) continue;
			const v = new DataView(b.buffer);
			// seq, gen, and their sum as the check.
			if (v.getUint32(8) === v.getUint32(0) + v.getUint32(4) + 77 && v.getUint32(0) > this.seq) [this.seq, this.gen] = [v.getUint32(0), v.getUint32(4)];
		}
	}
	static async open(d: MemDir, lazy: boolean): Promise<ModelDisk> {
		return new ModelDisk(await d.open("data", true), await d.open("head", true), lazy);
	}
	write(block: number, v: number): void {
		if (this.sealed) {
			this.gen++;
			this.seq++;
			const b = new Uint8Array(24), dv = new DataView(b.buffer);
			dv.setUint32(0, this.seq);
			dv.setUint32(4, this.gen);
			dv.setUint32(8, this.seq + this.gen + 77);
			writeFull(this.head, b, (this.seq & 1) * 512);
			if (!this.lazy) this.head.flush();
			this.sealed = false;
		}
		writeFull(this.data, new Uint8Array(BLOCK).fill(v), block * BLOCK);
	}
	flush(): void {
		this.data.flush();
	}
	read(): string {
		const b = new Uint8Array(BLOCKS * BLOCK);
		readFull(this.data, b, 0);
		return Buffer.from(b).toString("latin1");
	}
	snapshotState(): DiskState {
		return { name: "model", identity: "model", gen: this.gen };
	}
	seal(): DiskState {
		this.data.flush();
		this.sealed = true;
		return this.snapshotState();
	}
}

const now = (disk: GuardedDisk) => ({ kernelId: "k", abi: "a", cpus: 1, memoryBytes: 4 * PAGE, disks: [disk] });

/** Runs machines with crashes. Returns how many resumes there were, and how many were wrong. */
async function run(seed: number, rounds: number, lazy: boolean): Promise<{ resumed: number; cold: number; wrong: number }> {
	const r = rng(seed), d = new MemDir(r), n = { resumed: 0, cold: 0, wrong: 0 };
	const codec = new Codec(wasm);
	for (let i = 0; i < rounds; i++) {
		const disk = await ModelDisk.open(d, lazy), snap = await SnapFile.open(d, codec);
		// The guest's memory holds its view of the disk: the first bytes of each block.
		let mem = new Uint8Array(4 * PAGE);
		const m = snapshotMatches(snap, now(disk));
		const loaded = m.ok && await snap.load(mem, 0).then(() => true, () => false);
		const view = () => Buffer.from(mem.subarray(0, BLOCKS * BLOCK)).toString("latin1");
		if (loaded) {
			n.resumed++;
			if (view() !== disk.read()) n.wrong++;
		} else {
			n.cold++;
			mem = new Uint8Array(4 * PAGE);
			mem.set(Buffer.from(disk.read(), "latin1"));
		}
		d.fuse = Math.floor(r() * 60);
		try {
			for (;;) {
				const what = r();
				if (what < 0.5) {
					const b = Math.floor(r() * BLOCKS), v = Math.floor(r() * 256);
					disk.write(b, v);
					mem.fill(v, b * BLOCK, (b + 1) * BLOCK);
				} else if (what < 0.6) disk.flush();
				else if (what < 0.85) {
					const state = disk.seal();
					const meta: SnapMeta = { version: 2, kernelId: "k", abi: "a", cpus: 1, memoryBytes: mem.length, savedAt: 0, disks: [state], host: {} };
					await snap.save(mem, undefined, meta);
					// Frozen: thrown away here, or it runs on.
					if (r() < 0.6) throw new Crash("released");
				} else d.fuse -= 3;
			}
		} catch (e) {
			if (!(e instanceof Crash)) throw e;
		}
		d.crash(r() < 0.4);
	}
	return n;
}

test("a resume never meets a disk that is newer than the snapshot", async () => {
	const sum = { resumed: 0, cold: 0, wrong: 0 };
	for (let seed = 0; seed < 60; seed++) {
		const n = await run(seed, 150, false);
		assert.equal(n.wrong, 0, `seed ${seed}`);
		sum.resumed += n.resumed;
		sum.cold += n.cold;
	}
	console.log(`# ${sum.resumed} resumes, ${sum.cold} cold boots, 0 wrong`);
	assert.ok(sum.resumed > 1000 && sum.cold > 1000);
});

test("the model finds the fault of a disk that does not flush its generation", async () => {
	let wrong = 0;
	for (let seed = 0; seed < 60; seed++) wrong += (await run(seed, 150, true)).wrong;
	console.log(`# ${wrong} wrong resumes with the fault`);
	assert.ok(wrong > 0);
});

const disk = (o: Partial<DiskState> = {}): GuardedDisk => ({ snapshotState: () => ({ name: "d", identity: "a", gen: 4, stamp: "s", ...o }) });

test("each part of the machine's identity counts", async () => {
	const d = new MemDir(rng(1)), codec = new Codec(wasm), snap = await SnapFile.open(d, codec);
	assert.equal(snapshotMatches(snap, now(disk())).ok, false);
	const meta: SnapMeta = { version: 2, kernelId: "k", abi: "a", cpus: 1, memoryBytes: 4 * PAGE, savedAt: 0, disks: [disk().snapshotState!()], host: {} };
	await snap.save(new Uint8Array(4 * PAGE), undefined, meta);
	const ok = now(disk());
	assert.equal(snapshotMatches(snap, ok).ok, true);
	for (const [o, code] of [
		[{ kernelId: "k2" }, "snapshot-other-kernel"], [{ abi: "b" }, "snapshot-other-abi"], [{ cpus: 2 }, "snapshot-other-cpus"], [{ memoryBytes: 8 * PAGE }, "snapshot-other-memory"],
		[{ disks: [] }, "snapshot-other-disk"], [{ disks: [disk(), disk()] }, "snapshot-other-disk"], [{ disks: [{}] }, "snapshot-other-disk"],
		[{ disks: [disk({ identity: "b" })] }, "snapshot-other-disk"], [{ disks: [disk({ gen: 5 })] }, "snapshot-old"],
		[{ disks: [disk({ gen: 3 })] }, "snapshot-old"], [{ disks: [disk({ stamp: "t" })] }, "snapshot-old"],
	] as const) {
		const m = snapshotMatches(snap, { ...ok, ...o });
		assert.ok(!m.ok && m.code === code, JSON.stringify([o, m]));
		// A release can come back to it only if no disk was written.
		if (!m.ok) assert.equal(goodElsewhere(m.code), "kernelId" in o || "abi" in o || "cpus" in o || "memoryBytes" in o);
	}
	const both = snapshotMatches(snap, { ...ok, kernelId: "k2", disks: [disk({ gen: 5 })] });
	assert.ok(!both.ok && both.code === "snapshot-old", "the disk decides before the kernel");
});

test("an unsupported CPU change leaves the saved machine available to its original profile", async () => {
	const { openRecoveryPoint } = await import("../src/disk-points.ts");
	const { withBootHandles } = await import("../src/vm-snapshot.ts");
	const dir = new MemDir(), mem = new Uint8Array(PAGE).fill(41);
	const now = { cpus: 2, kernelId: "k", abi: "a", memoryBytes: PAGE, disks: [disk()] };
	const meta = { ...now, version: 2, cpus: 4, disks: [now.disks[0]!.snapshotState!()] };
	let s = await SnapFile.open(dir, new Codec(wasm));
	await s.save(mem, undefined, meta);
	let closed = false;
	await assert.rejects(withBootHandles(async keep => {
		keep({ close() { closed = true; } });
		return openRecoveryPoint(keep(s), now, false);
	}), { code: "snapshot-other-cpus" });
	assert.ok(closed);
	s = await SnapFile.open(dir, new Codec(wasm));
	try {
		assert.equal((await openRecoveryPoint(s, { ...now, cpus: 4 }, false)).ok, true);
		const out = new Uint8Array(PAGE);
		await s.load(out, 0);
		assert.deepEqual(out, mem);
		const stale = await openRecoveryPoint(s, { ...now, disks: [disk({ gen: 5 })] }, false);
		assert.ok(!stale.ok && stale.code === "snapshot-old");
		await s.save(mem, undefined, { ...meta, cpus: 2, requestedCpus: 4 });
		assert.equal((await openRecoveryPoint(s, { ...now, cpus: 4 }, false)).ok, true);
	} finally { s.close(); }
});

test("a failed disk open releases a late handle", async () => {
	const { withBootHandles } = await import("../src/vm-snapshot.ts");
	const late = Promise.withResolvers<{ close(): void }>();
	let count = 0;
	await assert.rejects(withBootHandles(async keep => {
		await Promise.all([late.promise.then(keep), Promise.reject(new Error("open failed"))]);
	}), /open failed/);
	late.resolve({ close() { count++; } });
	await late.promise;
	assert.equal(count, 1);
});

test("a failed first save on newer disks leaves RAM available for its original disk points", async () => {
	const { openRecoveryPoint } = await import("../src/disk-points.ts");
	const { prepareColdBoot } = await import("../src/vm-snapshot.ts");
	const dir = new MemDir(), original = [disk(), disk({ name: "extra", identity: "b" })];
	const now = { cpus: 1, kernelId: "k", abi: "a", memoryBytes: PAGE, disks: original };
	const meta = { ...now, version: 2, disks: original.map(d => d.snapshotState!()) };
	const ram = new Uint8Array(PAGE).fill(73);
	let snap = await SnapFile.open(dir, new Codec(wasm));
	await snap.save(ram, undefined, meta);
	await snap.prove(snap.current);
	snap.close();

	for (const change of [{ gen: 5 }, { identity: "replacement" }]) {
		snap = await SnapFile.open(dir, new Codec(wasm));
		const live = [original[0]!, disk({ name: "extra", identity: "b", ...change })];
		const match = await openRecoveryPoint(snap, { ...now, disks: live }, false);
		assert.ok(!match.ok);
		assert.equal(match.code, "gen" in change ? "snapshot-old" : "snapshot-other-disk");
		assert.equal(await prepareColdBoot(snap, match), false);
		dir.full = true;
		try {
			await assert.rejects(snap.save(new Uint8Array(PAGE), undefined, {
				...meta, disks: live.map(d => d.snapshotState!()),
			}), { name: "QuotaExceededError" });
		} finally {
			dir.full = false;
			snap.close();
		}
	}
	snap = await SnapFile.open(dir, new Codec(wasm));
	try {
		assert.ok((await openRecoveryPoint(snap, now, false)).ok);
		const restored = new Uint8Array(PAGE);
		await snap.load(restored, 0);
		assert.deepEqual(restored, ram);
	} finally { snap.close(); }
});

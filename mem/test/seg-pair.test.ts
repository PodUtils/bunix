// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { copyPoint } from "../../disk/src/copy-point.ts";
import { SegDevice } from "../../disk/src/device.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { ModelDir } from "../../disk/test/model.ts";
import { Codec, PAGE } from "../src/codec.ts";
import { openRecoveryPoint, retainDiskPoints } from "../src/disk-points.ts";
import type { SnapMeta } from "../src/guard.ts";
import { SnapFile } from "../src/snapfile.ts";
import { Drive, interrupted, noSpace } from "./saves-disk.ts";
import { codecWasm, rng } from "./util.ts";

const profile = { kernelId: "linux", abi: "test", cpus: 1, memoryBytes: PAGE };
const data = (byte: number) => new Uint8Array(PAGE).fill(byte);
const wasm = codecWasm();

async function machine(seed = 23, before?: (disk: number, op: string) => void) {
	const dirs = [new ModelDir(), new ModelDir()], ram = new Drive(rng(seed));
	const open = async (create = false) => Promise.all(dirs.map(async (dir, i) => {
		const backend = dir.mount(), openFile = backend.open;
		if (before) backend.open = async (name, create) => {
			const f = await openFile(name, create);
			return {
				...f,
				write(bytes, opts) { before(i, "write"); return f.write(bytes, opts); },
				flush() { before(i, "flush"); f.flush(); },
				truncate(size) { before(i, "truncate"); f.truncate(size); },
			};
		};
		const disk = await SegDisk.open(backend, { create, batch: 4, waitMs: 0 });
		if (create) await disk.format({ size: 64 * PAGE, segment: 192 * 1024 });
		return new SegDevice(disk);
	}));
	const memory = () => SnapFile.open(ram, new Codec(wasm));
	let disks = await open(true), file = await memory();
	const close = async () => {
		for (const d of disks) d.close();
		await file.close();
	};
	return {
		get disks() { return disks; },
		ram, close,
		async save(n: number, log: (message: string) => void = assert.fail, host = {}) {
			const seals = disks.map(d => d.snapshotSeal());
			await Promise.all(seals.map(s => s.done));
			const meta: SnapMeta = { ...profile, version: 2, savedAt: n, disks: seals.map(s => s.state), host };
			await retainDiskPoints(file, disks, meta, log);
			for (const state of meta.disks) assert.ok(state.point);
			await file.save(data(n), undefined, meta);
			await file.prove(file.current);
			return meta;
		},
		async cut(mode: "kill" | "power" | "discard" = "discard") {
			for (const dir of dirs) {
				if (mode === "kill") dir.kill();
				else dir.powerCut(rng(seed));
			}
			ram.restart(mode !== "kill", mode === "discard");
			await close();
			disks = await open();
			file = await memory();
		},
		async recoverCopy(meta: SnapMeta) {
			const copies: SegDevice[] = [];
			try {
				for (const [i, d] of disks.entries()) {
					const dir = new ModelDir();
					const out = await SegDisk.open(dir.mount(), { create: true });
					try { await copyPoint(d.disk, meta.disks[i]!, out, "copy"); }
					finally { out.close(); }
					dir.kill();
					const copy = new SegDevice(await SegDisk.open(dir.mount(), { machine: "copy" }));
					copies.push(copy);
					const buf = data(0);
					await copy.read(0, [buf]);
					assert.deepEqual(buf, data(i + 1));
				}
				const match = await openRecoveryPoint(file, { ...profile, disks: copies });
				assert.ok(match.ok);
				assert.deepEqual(match.meta, meta);
				const buf = data(0);
				await file.load(buf, 0);
				assert.deepEqual(buf, data(meta.savedAt));
			} finally { for (const d of copies) d.close(); }
		},
		async recover(fresh = false) {
			const match = await openRecoveryPoint(file, { ...profile, disks }, fresh);
			if (!match.ok) return match.code;
			const buf = data(0);
			await file.load(buf, 0);
			assert.deepEqual(buf, data(match.meta.savedAt));
			return match.meta.savedAt;
		},
	};
}

for (const changed of [false, true]) test("a cut before the new RAM head with a different second disk: " + changed, async t => {
	const m = await machine();
	t.after(m.close);
	for (const [i, d] of m.disks.entries()) await d.write(0, [data(i + 1)]);
	const first = await m.save(1);
	for (const [i, d] of m.disks.entries()) {
		await d.write(0, [data(i && changed ? 3 : i + 1)]);
		await d.flush();
	}
	const live = m.disks.map(d => d.snapshotState().gen);
	m.ram.before = e => { if (e.op === "write" && e.at < 8192) throw noSpace; };
	await assert.rejects(m.save(2), e => e === noSpace);
	await m.cut();
	assert.deepEqual(m.disks.map(d => d.snapshotState().gen), live);
	assert.equal(await m.recover(), changed ? "snapshot-old" : 1);
	for (const [i, d] of m.disks.entries()) {
		assert.equal(d.snapshotState().gen, changed ? live[i] : first.disks[i]!.gen);
		const buf = data(0);
		await d.read(0, [buf]);
		assert.deepEqual(buf, data(i && changed ? 3 : i + 1));
		await d.write(0, [data(4)]);
		assert.notEqual(d.snapshotState().gen, first.disks[i]!.gen);
	}
});

test("retire old points and interrupted stages before the next seal", async t => {
	const m = await machine();
	t.after(m.close);
	for (let i = 1; i <= 16; i++) {
		for (const d of m.disks) await d.write(0, [data(i)]);
		m.ram.before = i % 8 ? e => { if (e.op === "write") throw noSpace; } : undefined;
		if (m.ram.before) await assert.rejects(m.save(i), e => e === noSpace);
		else await m.save(i);
	}
	await m.cut();
	assert.equal(await m.recover(), 16);
});

test("a cut or full drive at each RAM operation after two disk maps", async t => {
	async function trial(cut: number, fault: "kill" | "power" | "full", plant = false) {
		const m = await machine(817 + cut);
		try {
			for (const [i, d] of m.disks.entries()) await d.write(0, [data(i + 1)]);
			if (plant) {
				// Publish the token before the second drive has stored its map.
				const d = m.disks[1]!, retain = d.retainSnapshotPoint.bind(d);
				d.retainSnapshotPoint = async state => `seglog/1/${d.disk.super.id}/${state.gen}`;
				await m.save(1);
				d.retainSnapshotPoint = retain;
			} else await m.save(1);
			for (const [i, d] of m.disks.entries()) {
				await d.write(0, [data(i + 1)]);
				await d.flush();
			}
			let steps = 0, hit = false;
			const error = fault === "full" ? noSpace : interrupted;
			m.ram.before = () => {
				if (++steps === cut) hit = true;
				if (hit) throw error;
			};
			try {
				await m.save(2, message => {
					assert.ok(hit);
					assert.equal(message, "disk point cleanup: " + error.message);
				});
			} catch (e) {
				if (e !== error) throw e;
			}
			m.ram.before = undefined;
			assert.equal(hit, cut !== 0);
			await m.cut(fault === "full" ? "discard" : fault);
			const serial = await m.recover();
			for (const [i, d] of m.disks.entries()) {
				const buf = data(0);
				await d.read(0, [buf]);
				assert.deepEqual(buf, data(i + 1));
			}
			if (plant) assert.equal(serial, "snapshot-old");
			else if (cut) assert.ok(serial === 1 || serial === 2);
			else assert.equal(serial, 2);
			return steps;
		} finally { await m.close(); }
	}
	const count = await trial(0, "kill");
	for (const fault of ["kill", "power", "full"] as const) {
		for (let cut = 1; cut <= count; cut++) await trial(cut, fault);
	}
	await trial(1, "power", true);
	t.diagnostic(`${count} RAM operations, ${3 * count} reopens, one missing map detected`);
});

test("a fresh boot skips saved maps and a normal return checks both drives", async t => {
	const m = await machine();
	t.after(m.close);
	for (const d of m.disks) await d.write(0, [data(1)]);
	await m.save(1);
	for (const d of m.disks) await d.write(0, [data(1)]);
	await Promise.all(m.disks.map(d => d.flush()));
	await m.cut();
	let calls = 0;
	for (const d of m.disks) {
		const open = d.openSnapshotPoint.bind(d);
		d.openSnapshotPoint = state => { calls++; return open(state); };
	}
	assert.equal(await m.recover(true), "snapshot-unwanted");
	assert.equal(calls, 0);
	assert.equal(await m.recover(), 1);
	assert.equal(calls, 2);
});

for (const confirmed of [false, true]) test("interrupt both disk checkpoints and RAM, confirmed change: " + confirmed, async t => {
	const runs = Number(process.env.PAIR_CUTS ?? 0);
	assert.ok(Number.isSafeInteger(runs) && runs >= 0);
	const counts = { previous: 0, next: 0, cold: 0 };
	async function trial(index: number, fault: "kill" | "power" | "full", seed: number) {
		const steps: string[] = [];
		let active = false, hit = false;
		const error = fault === "full" ? noSpace : interrupted;
		const check = (disk: number, op: string) => {
			if (!active) return;
			if (!hit) steps.push(disk + "-" + op);
			if (steps.length === index) hit = true;
			if (hit) throw error;
		};
		const m = await machine(seed, check);
		try {
			for (const [i, d] of m.disks.entries()) await d.write(0, [data(i + 1)]);
			const old = await m.save(1);
			const expected = [1, confirmed ? 3 : 2];
			// The second disk starts a generation even for a write of the same bytes.
			const second = m.disks[1]!;
			await second.write(0, [data(expected[1]!)]);
			if (confirmed) await second.flush();
			assert.notEqual(second.snapshotState().gen, old.disks[1]!.gen);
			m.ram.before = e => check(2, e.op);
			active = true;
			try {
				await m.save(2, message => {
					assert.ok(hit);
					assert.equal(message, "disk point cleanup: " + error.message);
				});
			} catch (e) {
				if (!hit || e !== error && !(e instanceof Error && e.cause === error)) throw e;
			} finally { active = false; }
			assert.equal(hit, index > 0);
			await m.cut(fault === "full" ? "discard" : fault);
			const serial = await m.recover();
			for (const [i, d] of m.disks.entries()) {
				const buf = data(0);
				await d.read(0, [buf]);
				assert.deepEqual(buf, data(expected[i]!));
				assert.ok(d.disk.store.retained.has(old.disks[i]!.gen));
			}
			if (!index) assert.equal(serial, 2);
			else if (serial === 2) counts.next++;
			else if (confirmed) {
				assert.equal(serial, "snapshot-old");
				await m.recoverCopy(old);
				assert.equal(await m.recover(), "snapshot-old");
				const buf = data(0);
				await m.disks[1]!.read(0, [buf]);
				assert.deepEqual(buf, data(3));
				counts.cold++;
			} else {
				assert.equal(serial, 1);
				counts.previous++;
			}
			return steps;
		} finally { await m.close(); }
	}
	const sequence = await trial(0, "kill", 123);
	for (const disk of [0, 1, 2]) {
		assert.ok(sequence.includes(disk + "-write"));
		assert.ok(sequence.includes(disk + "-flush"));
	}
	for (const fault of ["kill", "power", "full"] as const) {
		const n = fault === "kill" ? Math.max(runs, sequence.length) : sequence.length;
		for (let i = 0; i < n; i++) {
			const at = i % sequence.length + 1;
			assert.deepEqual(await trial(at, fault, i + 1), sequence.slice(0, at));
		}
		t.diagnostic(fault + " " + n + " " + JSON.stringify(counts));
		counts.previous = counts.next = counts.cold = 0;
	}
});

test("a full rotation can retire interrupted disk points after reusing a delta file", async t => {
	const m = await machine();
	t.after(m.close);
	const change = async (i: number) => {
		for (const d of m.disks) await d.write(0, [data(i)]);
	};
	for (let i = 1; i <= 4; i++) {
		await change(i);
		// The larger replacement overwrites the metadata of the old delta.
		await m.save(i, assert.fail, i === 4 ? { text: "x".repeat(PAGE) } : {});
		// Leave two slots in the first file. Save twice without loading a delta base.
		if (i >= 2) await m.cut();
	}
	assert.equal(await m.recover(), 4);
	for (let i = 5; i <= 12; i++) {
		await change(4);
		m.ram.before = e => { if (e.op === "write") throw noSpace; };
		await assert.rejects(m.save(i), e => e === noSpace);
		m.ram.before = undefined;
		await m.cut();
		assert.equal(await m.recover(), 4);
	}
	await m.save(13);
	await m.cut();
	assert.equal(await m.recover(), 13);
});

test("a cut while clearing a rotation target keeps the published pair", async t => {
	for (const mode of ["kill", "power", "discard"] as const) {
		for (const step of ["truncate", "flush", "write"] as const) {
			const m = await machine();
			try {
				for (const d of m.disks) await d.write(0, [data(1)]);
				for (const i of [1, 2, 3]) {
					await m.save(i);
					if (i >= 2) await m.cut();
				}
				let clearing = false;
				m.ram.after = e => {
					if (e.op === "truncate") clearing = true;
					if (clearing && e.op === step) throw interrupted;
				};
				await assert.rejects(m.save(4), e => e === interrupted);
				m.ram.after = undefined;
				await m.cut(mode);
				assert.equal(await m.recover(), 3);
				for (const d of m.disks) {
					const bytes = data(0);
					await d.read(0, [bytes]);
					assert.deepEqual(bytes, data(1));
				}
				await m.save(5);
				await m.cut();
				assert.equal(await m.recover(), 5);
			} finally { await m.close(); }
		}
		t.diagnostic(mode + " after truncate, flush and first write");
	}
});

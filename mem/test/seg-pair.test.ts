// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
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

async function machine(seed = 23) {
	const dirs = [new ModelDir(), new ModelDir()], ram = new Drive(rng(seed));
	const open = async (create = false) => Promise.all(dirs.map(async dir => {
		const disk = await SegDisk.open(dir.mount(), { create, batch: 4, waitMs: 0 });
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
		async save(n: number, log: (message: string) => void = assert.fail) {
			const seals = disks.map(d => d.snapshotSeal());
			await Promise.all(seals.map(s => s.done));
			const meta: SnapMeta = { ...profile, version: 2, savedAt: n, disks: seals.map(s => s.state), host: {} };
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

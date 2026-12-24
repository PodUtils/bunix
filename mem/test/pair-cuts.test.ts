// SPDX-License-Identifier: 0BSD
// Use real RAM publications and two small file-backed disk point models.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Codec, PAGE } from "../src/codec.ts";
import { openRecoveryPoint } from "../src/disk-points.ts";
import type { DiskState, GuardedDisk, SnapMeta } from "../src/guard.ts";
import { SnapFile } from "../src/snapfile.ts";
import { Drive, noSpace, interrupted } from "./saves-disk.ts";
import { codecWasm, rng } from "./util.ts";

const wasm = codecWasm();
const machine = { kernelId: "kernel", abi: "devices", cpus: 1, memoryBytes: PAGE };
const state = (disk: number, gen: number): DiskState => ({
	name: "disk-" + disk, identity: "disk-" + disk, gen, point: `disk-${disk}-point-${gen}`,
});
const block = (disk: number, gen: number) => new Uint8Array(1024).fill(10 * gen + disk);
const ram = (gen: number) => new Uint8Array(PAGE).fill(gen);

async function pin(dir: Drive, disk: number, gen: number) {
	const file = await dir.open(state(disk, gen).point!, true);
	try {
		file.write(block(disk, gen), { at: 0 });
		file.flush();
		await dir.syncNames();
	} finally { file.close(); }
}

function reader(dir: Drive, disk: number) {
	// The live disks moved on. Both adapters must reopen the saved maps.
	let selected = state(disk, 3), data = block(disk, 3);
	const device: GuardedDisk = {
		snapshotState: () => selected,
		async openSnapshotPoint(saved) {
			if (!dir.files.has(saved.point!)) return null;
			const file = await dir.open(saved.point!, false), bytes = new Uint8Array(1024);
			try {
				if (file.read(bytes, { at: 0 }) !== bytes.length) return null;
			} finally { file.close(); }
			return { activate() { selected = saved; data = bytes; }, close() {} };
		},
	};
	return { device, data: () => data };
}

async function publish(snap: SnapFile, dir: Drive, gen: number, plant: boolean) {
	const states = [state(0, gen), state(1, gen)];
	const meta: SnapMeta = { ...machine, disks: states, version: 2, host: {}, savedAt: gen };
	await pin(dir, 0, gen);
	if (!plant) await pin(dir, 1, gen);
	await snap.save(ram(gen), undefined, meta);
	if (plant) await pin(dir, 1, gen);
}

async function trial(cut: number, mode: "kill" | "power" | "full", plant = false) {
	const dir = new Drive(rng(cut + 13));
	const open = () => SnapFile.open(dir, new Codec(wasm));
	let snap = await open();
	await publish(snap, dir, 1, false);
	await snap.prove(snap.current);
	let operations = 0, finished = false;
	dir.before = () => {
		if (operations++ !== cut) return;
		throw mode === "full" ? noSpace : interrupted;
	};
	try {
		await publish(snap, dir, 2, plant);
		finished = true;
	} catch (error) {
		if (error !== noSpace && error !== interrupted) throw error;
	}
	dir.before = undefined;
	snap.close();
	dir.restart(mode !== "kill");
	snap = await open();
	try {
		const [a, b] = [reader(dir, 0), reader(dir, 1)] as const;
		const m = await openRecoveryPoint(snap, { ...machine, disks: [a.device, b.device] });
		if (!m.ok) return { operations, cold: true };
		const gen = m.meta.savedAt;
		assert.ok(gen === 2 || !finished && gen === 1);
		const bytes = new Uint8Array(PAGE);
		await snap.load(bytes, 0);
		assert.deepEqual(bytes, ram(gen));
		assert.deepEqual(a.data(), block(0, gen));
		assert.deepEqual(b.data(), block(1, gen));
		return { operations, cold: false };
	} finally { snap.close(); }
}

test("each interrupted publication reopens one complete pair on two disks", async () => {
	const { operations } = await trial(-1, "kill");
	assert.ok(operations >= 8);
	for (const mode of ["kill", "power", "full"] as const) {
		for (let cut = 0; cut <= operations; cut++) {
			assert.equal((await trial(cut, mode)).cold, false, `${mode} at operation ${cut}`);
		}
	}
	console.log(`${operations} storage operations, ${3 * (operations + 1)} reopen checks`);
});

test("publishing before the second disk point is durable is detected", async () => {
	const { operations } = await trial(-1, "kill", true);
	let missing = 0;
	for (let cut = 0; cut < operations; cut++) {
		if ((await trial(cut, "power", true)).cold) missing++;
	}
	assert.ok(missing > 0);
	console.log(`${missing} cuts found the missing second disk point`);
});

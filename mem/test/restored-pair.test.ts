// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../../disk/src/device.ts";
import { SegDisk } from "../../disk/src/disk.ts";
import { exportDisk, importDisk } from "../../disk/src/image.ts";
import { ModelDir } from "../../disk/test/model.ts";
import { Codec, PAGE } from "../src/codec.ts";
import { openRecoveryPoint } from "../src/disk-points.ts";
import type { SnapMeta } from "../src/guard.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { Drive, interrupted, noSpace } from "./saves-disk.ts";
import { codecWasm, rng } from "./util.ts";

const profile = { kernelId: "kernel", abi: "devices", cpus: 4, memoryBytes: PAGE };
const wasm = codecWasm();
const data = (value: number) => new Uint8Array(PAGE).fill(value);
const open = (dir: Drive) => SnapFile.open(dir, new Codec(wasm));

async function save(snap: SnapFile, devices: SegDevice[], serial: number) {
	const seals = devices.map(d => d.snapshotSeal());
	await Promise.all(seals.map(s => s.done));
	const meta: SnapMeta = { ...profile, disks: seals.map(s => s.state), version: 2, host: {}, savedAt: serial };
	await snap.save(data(serial), undefined, meta);
	await snap.prove(snap.current);
}

async function readBlocks(devices: SegDevice[], serial: number) {
	const buf = new Uint8Array(PAGE);
	for (const [i, disk] of devices.entries()) {
		await disk.read(0, [buf]);
		assert.deepEqual(buf, data(10 * serial + i));
	}
}

async function readPair(snap: SnapFile, devices: SegDevice[]) {
	const match = await openRecoveryPoint(snap, { ...profile, disks: devices });
	assert.ok(match.ok);
	const serial = match.meta.savedAt;
	const buf = new Uint8Array(PAGE);
	await snap.load(buf, 0);
	assert.deepEqual(buf, data(serial));
	return serial;
}

test("each cut during the first RAM save on two imported disks preserves the pair", async t => {
	const disks: SegDevice[] = [], copies: SegDevice[] = [];
	const ram = new Drive(rng(851));
	const make = async (name: string, source?: SegDevice) => {
		const dir = new ModelDir(), disk = await SegDisk.open(dir.mount(), { name, create: true, batch: 4 });
		try {
			if (source) await importDisk(disk, exportDisk(source.disk), { segment: 192 * 1024 });
			else await disk.format({ size: 256 * PAGE, segment: 192 * 1024 });
		} finally { disk.close(); }
		dir.powerCut(rng(432));
		const device = new SegDevice(await SegDisk.open(dir.mount(), { name }));
		t.after(() => device.close());
		return device;
	};
	for (const name of ["system", "data"]) disks.push(await make(name));
	for (const serial of [1, 2]) {
		for (const [i, d] of disks.entries()) {
			await d.write(0, [data(10 * serial + i)]);
			await d.flush();
		}
		const snap = await open(ram);
		try { await save(snap, disks, serial); } finally { snap.close(); }
		if (serial === 1) for (const d of disks) copies.push(await make(d.disk.name, d));
	}
	const source = await open(ram);
	try {
		for (const pair of [disks, copies]) {
			await assert.rejects(openRecoveryPoint(source, { ...profile, cpus: 2, disks: pair }), { code: "snapshot-other-cpus" });
		}
		assert.equal(await readPair(source, disks), 2);
		assert.equal((await openRecoveryPoint(source, { ...profile, disks: [copies[0]!, disks[1]!] })).ok, false);
		assert.equal(await readPair(source, copies), 1);
	} finally { source.close(); }

	async function trial(cut: number, fault: "kill" | "power" | "full") {
		const dir = new Drive(rng(804 + cut));
		for (const name of FILES) {
			const f = await dir.open(name, true);
			f.write(ram.bytes(name), { at: 0 });
			f.flush();
			f.close();
		}
		await dir.syncNames();
		let snap = await open(dir), steps = 0, finished = false, injected = false;
		try {
			assert.equal(await readPair(snap, copies), 1);
			dir.before = () => {
				if (++steps === cut) injected = true;
				if (injected) throw fault === "full" ? noSpace : interrupted;
			};
			await save(snap, copies, 3);
			finished = true;
		} catch (e) {
			if (e !== interrupted && e !== noSpace) throw e;
		} finally { snap.close(); }
		assert.equal(injected, cut > 0);
		dir.before = undefined;
		dir.restart(fault === "power");
		snap = await open(dir);
		try {
			const serial = await readPair(snap, copies);
			assert.ok(serial === 3 || (!finished && serial === 1));
			await readBlocks(copies, 1);
			await readBlocks(disks, 2);
		} finally { snap.close(); }
		return steps;
	}
	const steps = await trial(0, "kill");
	assert.ok(steps >= 4);
	for (const fault of ["kill", "power", "full"] as const) {
		for (let cut = 1; cut <= steps; cut++) await trial(cut, fault);
	}
	console.log(`${steps} RAM storage operations, ${3 * steps} interrupted saves on two imported disks`);
});

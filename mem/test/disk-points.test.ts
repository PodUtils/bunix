// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Codec, PAGE } from "../src/codec.ts";
import { openRecoveryPoint } from "../src/disk-points.ts";
import { type DiskState, type GuardedDisk, type SnapMeta } from "../src/guard.ts";
import { DATA } from "../src/snaphead.ts";
import { FILES, SnapFile } from "../src/snapfile.ts";
import { Drive, interrupted, noSpace } from "./saves-disk.ts";
import { codecWasm, MemDir, rng } from "./util.ts";

const wasm = codecWasm();
const profile = { kernelId: "kernel", abi: "devices", cpus: 1, memoryBytes: PAGE };

function drive(name: string) {
	const saved: DiskState = { name, identity: name, gen: 2, point: "map-2" };
	const live = { name, identity: name, gen: 3 };
	const events: string[] = [];
	let active = live;
	const disk: GuardedDisk = {
		snapshotState: () => active,
		async openSnapshotPoint(state) {
			events.push("open");
			assert.deepEqual(state, saved);
			return {
				activate() { events.push("activate"); active = { ...saved }; },
				close() { events.push("close"); },
			};
		},
	};
	return { disk, saved, live, events };
}

async function fixture() {
	const dir = new MemDir(), a = drive("system"), b = drive("data");
	const meta: SnapMeta = { ...profile, version: 2, savedAt: 0, host: {}, disks: [a.saved, b.saved] };
	const bytes = new Uint8Array(PAGE).fill(17);
	const writer = await SnapFile.open(dir, new Codec(wasm));
	await writer.save(bytes, undefined, meta);
	await writer.prove(writer.current);
	writer.close();
	const snap = await SnapFile.open(dir, new Codec(wasm));
	return { dir, a, b, snap, bytes, now: { ...profile, disks: [a.disk, b.disk] } };
}

test("the return opens both saved disk views before selecting either", async t => {
	const { a, b, snap, bytes, now } = await fixture();
	t.after(() => snap.close());
	const open = b.disk.openSnapshotPoint!;
	b.disk.openSnapshotPoint = state => {
		assert.deepEqual(a.events, ["open"]);
		assert.equal(a.disk.snapshotState!().gen, 3);
		return open(state);
	};
	assert.equal((await openRecoveryPoint(snap, now)).ok, true);
	for (const d of [a, b]) {
		assert.deepEqual(d.events, ["open", "activate", "close"]);
		assert.equal(d.live.gen, 3);
		assert.deepEqual(d.disk.snapshotState!(), d.saved);
	}
	const restored = new Uint8Array(PAGE);
	await snap.load(restored, 0);
	assert.deepEqual(restored, bytes);
});

for (const cause of ["protected write", "read error", "external change", "different disk", "no adapter", "older disk", "bad RAM", "new kernel", "fresh boot"]) {
	test("both live disks stay selected after " + cause, async t => {
		const { a, b, snap, dir, now } = await fixture();
		t.after(() => snap.close());
		if (cause === "protected write") b.disk.openSnapshotPoint = async () => null;
		if (cause === "read error") b.disk.openSnapshotPoint = async () => { throw new Error("map read failed"); };
		if (cause === "external change") b.disk.snapshotState = () => ({ ...b.live, stamp: "another writer" });
		if (cause === "different disk") b.disk.snapshotState = () => ({ ...b.live, identity: "another disk" });
		if (cause === "no adapter") delete b.disk.openSnapshotPoint;
		if (cause === "older disk") b.live.gen = 1;
		if (cause === "bad RAM") dir.bytes("snapshot")[8192]! ^= 1;
		if (cause === "new kernel") now.kernelId = "another kernel";
		const tried = openRecoveryPoint(snap, now, cause === "fresh boot");
		if (cause === "read error") await assert.rejects(tried, /map read failed/);
		else assert.equal((await tried).ok, false);
		for (const d of [a, b]) {
			assert.equal(d.disk.snapshotState!().gen, d.live.gen);
			assert.deepEqual(d.events, d.events.length ? ["open", "close"] : []);
		}
	});
}

test("a restored disk set selects its matching retained RAM without disk points", async t => {
	const dir = new MemDir();
	const live = ["system", "data"].map(name => ({ name, identity: name, gen: 2 }));
	const disks = live.map(state => ({ snapshotState: () => state }));
	const bytes = (generation: number) => new Uint8Array(PAGE).fill(generation);
	for (const gen of [2, 3]) {
		const snap = await SnapFile.open(dir, new Codec(wasm));
		try {
			const meta: SnapMeta = { ...profile, version: 2, savedAt: gen, host: {}, disks: live.map(s => ({ ...s, gen })) };
			await snap.save(bytes(gen), undefined, meta);
			await snap.prove(snap.current);
		} finally { snap.close(); }
	}
	const snap = await SnapFile.open(dir, new Codec(wasm));
	t.after(() => snap.close());
	assert.equal(snap.meta<SnapMeta>()!.savedAt, 3);
	live[1]!.gen = 4;
	assert.equal((await openRecoveryPoint(snap, { ...profile, disks })).ok, false);
	assert.equal(snap.meta<SnapMeta>()!.savedAt, 3);
	live[1]!.gen = 2;
	live[0]!.identity = "replacement";
	assert.equal((await openRecoveryPoint(snap, { ...profile, disks })).ok, false);
	assert.equal(snap.meta<SnapMeta>()!.savedAt, 3);
	live[0]!.identity = "system";
	assert.ok((await openRecoveryPoint(snap, { ...profile, disks })).ok);
	const restored = new Uint8Array(PAGE);
	await snap.load(restored, 0);
	assert.deepEqual(restored, bytes(2));
});

test("a CPU refusal closes both prepared views without selecting them", async t => {
	const { a, b, snap, now } = await fixture();
	t.after(() => snap.close());
	await assert.rejects(openRecoveryPoint(snap, { ...now, cpus: 2 }), { code: "snapshot-other-cpus" });
	for (const drive of [a, b]) {
		assert.ok(drive.events.includes("open"));
		assert.equal(drive.events.includes("activate"), false);
		assert.equal(drive.events.filter(e => e === "open").length, drive.events.filter(e => e === "close").length);
		assert.deepEqual(drive.disk.snapshotState!(), drive.live);
	}
});

test("a compatible retained image starts when the newest image uses other CPUs", async t => {
	const ram = new MemDir();
	for (const cpus of [2, 4]) {
		const snap = await SnapFile.open(ram, new Codec(wasm));
		try {
			const meta: SnapMeta = { ...profile, cpus, version: 2, savedAt: cpus, host: {}, disks: [] };
			await snap.save(new Uint8Array(PAGE).fill(cpus), undefined, meta);
			await snap.prove(snap.current);
		} finally { snap.close(); }
	}
	const snap = await SnapFile.open(ram, new Codec(wasm));
	t.after(() => snap.close());
	assert.equal(snap.meta<SnapMeta>()?.cpus, 4);
	assert.ok((await openRecoveryPoint(snap, { ...profile, cpus: 2, disks: [] })).ok);
	const bytes = new Uint8Array(PAGE);
	await snap.load(bytes, 0);
	assert.deepEqual(bytes, new Uint8Array(PAGE).fill(2));
});

test("a damaged RAM image cannot supply the CPU count for a refusal", async t => {
	const ram = new MemDir();
	const disk = drive("data");
	disk.live.gen = disk.saved.gen;
	const now = { ...profile, disks: [disk.disk] };
	for (const cpus of [8, 4]) {
		const snap = await SnapFile.open(ram, new Codec(wasm));
		try {
			const meta: SnapMeta = { ...profile, cpus, version: 2, savedAt: cpus, host: {}, disks: [disk.saved] };
			await snap.save(new Uint8Array(PAGE).fill(cpus), undefined, meta);
			await snap.prove(snap.current);
		} finally { snap.close(); }
	}
	const snap = await SnapFile.open(ram, new Codec(wasm));
	t.after(() => snap.close());
	assert.equal(snap.meta<SnapMeta>()?.cpus, 4);
	ram.bytes(FILES[1])[DATA]! ^= 1;
	await assert.rejects(openRecoveryPoint(snap, now), { code: "snapshot-other-cpus", detail: "the save has 8 CPUs, this start requests 1" });
	ram.bytes(FILES[0])[DATA]! ^= 1;
	await assert.rejects(openRecoveryPoint(snap, now), { code: "snapshot-damaged" });
	assert.deepEqual(disk.events, []);
});

for (const newer of [{ kernelId: "other" }, { abi: "other" }, { memoryBytes: 2 * PAGE }]) {
	test("an incompatible newest head keeps the earlier machine reachable: " + Object.keys(newer)[0], async t => {
		const dir = new MemDir(), disk = drive("data");
		const now = { ...profile, cpus: 4, disks: [disk.disk] };
		for (const change of [{}, newer]) {
			const snap = await SnapFile.open(dir, new Codec(wasm));
			try {
				const meta: SnapMeta = { ...profile, cpus: 4, ...change, version: 2, savedAt: 0, host: {}, disks: [disk.live] };
				await snap.save(new Uint8Array(meta.memoryBytes).fill(change === newer ? 2 : 1), undefined, meta);
				await snap.prove(snap.current);
			} finally { await snap.close(); }
		}
		const snap = await SnapFile.open(dir, new Codec(wasm));
		t.after(() => snap.close());
		await assert.rejects(openRecoveryPoint(snap, { ...now, cpus: 2 }), { code: "snapshot-other-cpus" });
		assert.ok((await openRecoveryPoint(snap, now)).ok);
		const bytes = new Uint8Array(PAGE);
		await snap.load(bytes, 0);
		assert.deepEqual(bytes, new Uint8Array(PAGE).fill(1));
		assert.deepEqual(disk.events, []);
	});
}

for (const changed of [false, true]) {
	test("damage to the newest metadata after open preserves the earlier pair, changed disk=" + changed, async t => {
		const dir = new MemDir(), disk = drive("data");
		const now = { ...profile, disks: [disk.disk] };
		for (const value of [21, 42]) {
			const writer = await SnapFile.open(dir, new Codec(wasm));
			try {
				const meta: SnapMeta = { ...profile, version: 2, savedAt: value, host: {}, disks: [{ ...disk.live }] };
				await writer.save(new Uint8Array(PAGE).fill(value), undefined, meta);
				await writer.prove(writer.current);
			} finally { await writer.close(); }
		}
		let snap = await SnapFile.open(dir, new Codec(wasm));
		t.after(() => snap.close());
		assert.equal(snap.meta<SnapMeta>()?.savedAt, 42);
		const needle = Buffer.from('"savedAt":42');
		let damaged = 0;
		for (const name of FILES) {
			const bytes = dir.bytes(name), at = Buffer.from(bytes).indexOf(needle);
			if (at < 0) continue;
			bytes[at + needle.length - 1]! ^= 1;
			damaged++;
		}
		assert.ok(damaged);
		if (changed) disk.live.gen++;
		const match = await openRecoveryPoint(snap, now);
		if (changed) {
			assert.ok(!match.ok);
			const { prepareColdBoot } = await import("../src/vm-snapshot.ts");
			await prepareColdBoot(snap, match);
			await snap.close();
			snap = await SnapFile.open(dir, new Codec(wasm));
			const original = drive("data");
			assert.ok((await openRecoveryPoint(snap, { ...now, disks: [original.disk] })).ok, "keep the earlier pair for recovery");
		} else assert.ok(match.ok, "resume the earlier pair");
		const data = new Uint8Array(PAGE);
		await snap.load(data, 0);
		assert.deepEqual(data, new Uint8Array(PAGE).fill(21));
	});
}

for (const layout of ["shared", "separate", "full"] as const) {
	test("a cancelled save after CPU selection preserves both profiles: " + layout, async t => {
		const disk = drive("data");
		const meta = (cpus: number): SnapMeta => ({ ...profile, cpus, version: 2, savedAt: cpus, host: {}, disks: [{ ...disk.live }] });
		const bytes = (n: number) => new Uint8Array(PAGE).fill(n);
		async function trial(cut: number, fault: "kill" | "power" | "full") {
			const dir = new Drive(rng(100 + cut));
			const open = () => SnapFile.open(dir, new Codec(wasm));
			let snap = await open();
			const read = async (cpus: number) => {
				await snap.close();
				snap = await open();
				assert.ok((await openRecoveryPoint(snap, { ...profile, cpus, disks: [disk.disk] })).ok);
				const ram = bytes(0);
				await snap.load(ram, 0);
				assert.deepEqual(ram, bytes(ram[0]!));
				return ram[0];
			};
			try {
				await snap.save(bytes(2), undefined, meta(2));
				await snap.prove(snap.current);
				// A large delta forces the next save from this profile to rotate.
				if (layout === "full") await snap.save(bytes(3), undefined, meta(2));
				if (layout !== "shared") {
					await snap.close();
					snap = await open();
				}
				await snap.save(bytes(4), undefined, meta(4));
				await snap.prove(snap.current);
				const prior = layout === "full" ? 3 : 2;
				assert.equal(await read(2), prior);
				let steps = 0;
				const error = fault === "full" ? noSpace : interrupted;
				dir.before = () => { if (++steps === cut) throw error; };
				try {
					await snap.save(bytes(5), undefined, meta(2));
					assert.equal(cut, 0);
				} catch (e) {
					if (e !== error) throw e;
					assert.equal(steps, cut);
				}
				dir.before = undefined;
				await snap.close();
				dir.restart(fault !== "kill", fault === "full");
				assert.equal(await read(4), 4);
				const recovered = await read(2);
				if (cut) assert.ok(recovered === prior || recovered === 5);
				else assert.equal(recovered, 5);
				return steps;
			} finally { await snap.close(); }
		}
		const steps = await trial(0, "kill");
		assert.ok(steps >= 4);
		for (const fault of ["kill", "power", "full"] as const) {
			for (let cut = 1; cut <= steps; cut++) await trial(cut, fault);
		}
		t.diagnostic(3 * steps + " interrupted saves");
	});
}

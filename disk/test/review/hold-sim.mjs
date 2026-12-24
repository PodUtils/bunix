// SPDX-License-Identifier: 0BSD
// Run the existing simulators through the guest device on reopened disks.
// Their host faults, quotas and recovery oracles stay in control.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { manyCase } from "../many.ts";
import { random } from "../random.ts";
import { simCase } from "../sim.ts";

test("reopened disks hold guest requests in the crash and deep queue simulators", async t => {
	const first = Number(process.env.HOLD_FIRST ?? 913), count = Number(process.env.HOLD_SEEDS ?? 24);
	assert.ok(Number.isSafeInteger(first) && first >= 0 && Number.isSafeInteger(count) && count > 0);
	const original = SegDisk.open;
	const open = original.bind(SegDisk);
	t.after(() => { SegDisk.open = original; });
	const totals = { seeds: count, crashes: 0, deepCrashes: 0, holdsWithIO: 0, writes: 0, flushes: 0, trims: 0, limits: 0 };
	let schedule = random(first), devices = [];
	// A recording mock would keep every old disk and its complete host model.
	SegDisk.open = async (be, opts) => {
		const disk = await open(be, opts);
		if (opts?.create) return disk;
		const v = new SegDevice(disk);
		devices.push(v);
		v.hold.begin([4096, 65536, 2097152][Math.floor(schedule() * 3)]);
		let planned = false;
		const release = () => {
			if (planned) return;
			planned = true;
			totals.holdsWithIO++;
			const locked = schedule() < 0.5;
			v.hold.locked = locked;
			setImmediate(() => {
				v.hold.end();
				if (locked) setImmediate(() => { v.hold.locked = false; });
			});
		};
		return new Proxy(disk, { get(target, key) {
			if (["write", "discard", "writeZeroes", "flush"].includes(key)) return (...args) => {
				const held = v.hold.on;
				if (held) {
					release();
					if (key === "write") totals.writes++;
					else if (key === "flush") totals.flushes++;
					else totals.trims++;
				}
				const p = v[key](...args);
				if (held && !v.hold.on) totals.limits++;
				return p;
			};
			if (key === "read" || key === "close") return v[key].bind(v);
			if (key === "stop") return () => { v.hold.end(); return v.stop(); };
			const value = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		} });
	};
	for (let seed = first; seed < first + count; seed++) {
		schedule = random(seed ^ 0x69a97);
		devices = [];
		try {
			const single = await simCase(seed);
			assert.equal(single.error, null, `crash history ${seed}: ${single.error}`);
			totals.crashes += single.crashes;
			const deep = await manyCase(seed);
			assert.equal(deep.error, null, `deep queue ${seed}: ${deep.error}`);
			totals.deepCrashes += deep.crashes;
		} finally {
			// Recovery has already checked the bytes. Stop these devices' timers.
			for (const v of devices) v.close();
		}
	}
	assert.ok(totals.holdsWithIO && totals.writes && totals.flushes);
	t.diagnostic(JSON.stringify(totals));
});

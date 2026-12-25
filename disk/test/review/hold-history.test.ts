// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { SegDevice } from "../../src/device.ts";
import { SegDisk } from "../../src/disk.ts";
import { BLOCK, History, changesIn, dataOf } from "../history.ts";
import { ModelDir, PowerCut } from "../model.ts";
import { random } from "../random.ts";

const blocks = 16, opts = { batch: 2, waitMs: 0 };
const base = dataOf(1, 0, blocks);

async function baseline() {
	const dir = new ModelDir();
	const disk = await SegDisk.open(dir.mount(), { ...opts, create: true });
	await disk.format({ size: base.length, segment: 256 * 1024 });
	await disk.write(0, [base]);
	disk.seal();
	await disk.stop();
	return dir.dump();
}

async function trial(files: Record<string, Uint8Array>, seed: number, cut: number, power: boolean) {
	const dir = new ModelDir({ later: true }), r = random(seed);
	dir.load(files);
	const h = new History(blocks);
	h.flushed = h.change(0, blocks, false);
	const v = new SegDevice(await SegDisk.open(dir.mount(), opts));
	const point = v.disk.point, start = dir.calls;
	v.hold.begin(BLOCK);
	v.hold.locked = true;
	dir.cutAt = start + cut;
	try {
		for (let round = 0; round < 3; round++) {
			// Requests in a batch overlap. The next batch starts after a flush.
			const b = Math.floor(r() * blocks), pending = [];
			for (let i = 0; i < 5; i++) {
				const kind = i === 0 ? 0 : Math.floor(r() * 3);
				const op = h.change(b, 1, kind !== 0);
				if (kind === 0) pending.push(v.write(b * BLOCK, [dataOf(op, b, 1)]));
				if (kind === 1) pending.push(v.discard(b * BLOCK, BLOCK));
				if (kind === 2) pending.push(v.writeZeroes(b * BLOCK, BLOCK));
				if (i === 1) pending.push(v.flush());
			}
			const batch = Promise.allSettled(pending);
			if (!round) {
				v.hold.end();
				assert.equal(dir.calls, start, "a held request called the host");
				v.hold.locked = false;
			}
			for (const result of await batch) if (result.status === "rejected") throw result.reason;
			await v.flush();
			h.flushed = h.op;
		}
	} catch (e) {
		if (!(e instanceof PowerCut) || !dir.off) throw e;
	}
	const used = dir.calls - start;
	assert.ok(!Number.isFinite(cut) || dir.off, `cut ${cut} did not fire`);
	const recover = async () => {
		const disk = await SegDisk.open(dir.mount(), opts);
		const data = new Uint8Array(base.length);
		await disk.read(0, [data]);
		const where = `seed ${seed}, host call ${cut}, ${power ? "power" : "kill"}`;
		assert.equal(h.check(changesIn(data), true), null, where);
		if (disk.point.gen === point.gen) assert.deepEqual(data, base, where);
		return disk;
	};
	const sectors = random(seed ^ 0x45719);
	if (power) dir.powerCut(sectors);
	else dir.kill();
	v.close();
	const again = await recover();
	// A second loss must preserve what the first recovery showed.
	dir.powerCut(sectors);
	again.close();
	(await recover()).close();
	return used;
}

test("kill and power loss at each host call while held changes reach the disk", async t => {
	const files = await baseline();
	let cases = 0;
	for (let seed = 1; seed <= 12; seed++) {
		const calls = await trial(files, seed, Infinity, true);
		assert.ok(calls > 0);
		for (let cut = 1; cut <= calls; cut++) {
			for (const power of [false, true]) {
				await trial(files, seed, cut, power);
				cases++;
			}
		}
	}
	t.diagnostic(`${cases} cuts or kills during dispatch and flush, each with two recoveries`);
});

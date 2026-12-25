// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Machines } from "../../src/machines.ts";
import { RecordKeeper } from "../../src/record.ts";
import { ownRelease } from "../../src/setup/own.ts";
import { asRoot, MemDir, release } from "../unit/fakes.ts";

test("a site update and its rollback preserve the imported base and layer order", async () => {
	const old = (await release()).release;
	const newest = (await release({ kernel: "kernel 2", runtime: "runtime 2", image: "site image 2" })).release;
	const volumes = [1, 2, 3].map(n => ({
		digest: String(n).repeat(64), bytes: 8192,
		tree: String(n + 3).repeat(64), chunks: Buffer.alloc(32, n).toString("base64"),
	}));
	const info = { id: "alpine", version: "3", title: "Alpine" };
	const imported = ownRelease(volumes, info, "test", old);
	const machines = new Machines(asRoot(new MemDir()));
	const original = await machines.create({ release: imported, system: "test", own: info.id });
	const keeper = new RecordKeeper(original);
	const updated = await keeper.renew(newest, imported, machines, fn => fn());
	assert.ok(updated, "the changed site kernel must be tried");
	const restore = () => machines.startWith(original.id, () => assert.fail("the local release should exist"));
	const check = async (expected, previous) => {
		const { release: plan, record } = await restore();
		const s = plan.systems.test;
		assert.equal(record.own, info.id);
		assert.equal(record.previous, previous);
		assert.equal(s.kernel, expected.systems.test.kernel);
		assert.equal(s.runtime, expected.systems.test.runtime);
		assert.deepEqual([s.image, ...s.layers], volumes.map(v => v.digest));
		assert.equal(s.family, info.id);
		assert.equal(s.golden, null);
		for (const v of volumes) assert.equal(plan.parts[v.digest].tree, v.tree);
	};
	await check(newest, original.release);
	const reverted = await machines.goBack(keeper.now);
	assert.equal(reverted.release, original.release);
	assert.equal(reverted.refused, keeper.now.release);
	await check(old, null);
});

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { makeBase, save, MemoryFile } from "../../../disk/test/layer-tools.ts";
import { random } from "../../../disk/test/random.ts";
import { ContentBase, proveExport } from "../../src/share/base-content.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { openLayer } from "../../../disk/test/layer-tools.ts";

test("an unchanged layout can start from saved hashes without reading its data", async (t) => {
	const { file } = await makeBase(random(31)), first = await ContentBase.open(await file.open());
	const pack = await file.open(), load = t.mock.method(pack, "load");
	const again = await ContentBase.open(pack, structuredClone(first.proof));
	assert.equal(again.id, first.id);
	assert.equal(load.mock.callCount(), 0);
	const c = pack.next(0);
	await again.load(c, (data) => assert.ok(data.length));
	assert.equal(load.mock.callCount(), 1);
});

test("a base read delivers bytes only after checking the saved cluster digest", async (t) => {
	const { file } = await makeBase(random(32)), pack = await file.open();
	const checked = await ContentBase.open(pack), c = checked.next(0), read = pack.load.bind(pack);
	t.mock.method(pack, "load", (cluster: number, use: (data: Uint8Array) => void) => read(cluster, (data) => {
		const changed = data.slice();
		changed[0] = changed[0]! ^ 1;
		use(changed);
	}));
	let delivered = false;
	await assert.rejects(checked.load(c, () => { delivered = true; }), { name: "CorruptDiskError" });
	assert.equal(delivered, false);
});

test("the proposed export ID equals the installed file ID", async () => {
	const { file } = await makeBase(random(33)), layer = await openLayer(new ModelDir(), file, { create: true });
	try {
		const checked = proveExport(layer), exported = new MemoryFile(await save(checked.source));
		const installed = await ContentBase.open(await exported.open());
		assert.equal(checked.proof().id, installed.id);
	} finally {
		layer.close();
	}
});

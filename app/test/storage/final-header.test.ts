// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { BLOCK, dataOf } from "../../../disk/test/history.ts";
import { MemoryFile, all, makeBase, openLayer, save } from "../../../disk/test/layer-tools.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { random } from "../../../disk/test/random.ts";

test("a failed final header flush leaves reads usable and accepts the installed base", async (t) => {
	const { file, flat } = await makeBase(random(21)), home = new ModelDir();
	const layer = await openLayer(home, file, { create: true });
	const expected = flat.slice(), change = dataOf(17, 2, 1), later = dataOf(18, 3, 1);
	const failure = new Error("final header flush failed");
	let placed: MemoryFile | undefined, failed = false;
	try {
		await layer.write(2 * BLOCK, [change]);
		expected.set(change, 2 * BLOCK);
		await layer.flush();
		await assert.rejects(layer.replaceBase(async (source) => {
			const next = new MemoryFile(await save(source)), base = await next.open();
			return { id: base.id, place: async () => {
				placed = next;
				const flush = layer.top.flush.bind(layer.top);
				t.mock.method(layer.top, "flush", () => {
					if (failed) return flush();
					failed = true;
					throw failure;
				});
				return base;
			} };
		}), (e) => e === failure);
		assert.ok(placed && failed);
		assert.equal(layer.lost, false, "the read gate stayed closed after placement");
		assert.deepEqual(await all(layer), expected);
		layer.attach(await placed.open());
		await layer.write(3 * BLOCK, [later]);
		expected.set(later, 3 * BLOCK);
		await layer.flush();
		assert.deepEqual(await all(layer), expected);
	} finally {
		layer.close();
	}
	assert.ok(placed);
	const reopened = await openLayer(home, placed);
	try {
		assert.deepEqual(await all(reopened), expected);
	} finally {
		reopened.close();
	}
});

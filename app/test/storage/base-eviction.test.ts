// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { makeBase } from "../../../disk/test/layer-tools.ts";
import { random } from "../../../disk/test/random.ts";
import { ContentBase } from "../../src/share/base-content.ts";

test("an evicted cluster is checked again and a failed check can be retried", async (t) => {
	const { file } = await makeBase(random(48)), pack = await file.open(), checked = await ContentBase.open(pack);
	const first = checked.next(0);
	let c = first;
	for (let i = 0; i < 9; i++) {
		assert.ok(c >= 0);
		await checked.load(c, () => {});
		c = checked.next(c + 1);
	}
	const real = pack.load.bind(pack);
	const fault = t.mock.method(pack, "load", (cluster: number, use: (data: Uint8Array) => void) => real(cluster, (data) => {
		const bad = data.slice();
		bad[0] = bad[0]! ^ 255;
		use(bad);
	}));
	let delivered = false;
	await assert.rejects(checked.load(first, () => { delivered = true; }), { name: "CorruptDiskError" });
	assert.equal(delivered, false);
	fault.mock.restore();
	await checked.load(first, () => { delivered = true; });
	assert.equal(delivered, true);
});

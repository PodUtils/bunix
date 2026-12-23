// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseOf, baseText, imageOf, imageText, sameBase } from "../../src/machines.ts";

const digest = (i: number) => i.toString(16).padStart(64, "0");
test("a disk identifies its base and its ordered layers", () => {
	const image = digest(0), layers = [digest(1), digest(2)], base = { image, layers };
	assert.deepEqual(baseOf(baseText(base)), base);
	assert.equal(imageOf(baseText(base)), null);
	assert.equal(baseText({ image, layers: [] }), imageText(image));
	assert.equal(baseText({ image, layers: [] }), JSON.stringify({ bunix: 1, image }));
	assert.ok(!sameBase(base, { image, layers: layers.toReversed() }));
	assert.ok(!sameBase(base, { image: digest(3), layers }));
	for (const bad of [[digest(1), digest(1)], [image], [""], "x", {}, null, Array.from({ length: 89 }, (_, i) => digest(i + 1))]) {
		assert.equal(baseOf(JSON.stringify({ bunix: 2, image, layers: bad })), null);
	}
	assert.throws(() => baseText({ image, layers: Array.from({ length: 89 }, (_, i) => digest(i + 1)) }), /14/);
	assert.deepEqual(baseOf(baseText({ image, layers: Array.from({ length: 14 }, (_, i) => digest(i + 1)) }))?.layers.length, 14);
});

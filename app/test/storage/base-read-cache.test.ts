// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { makeBase } from "../../../disk/test/layer-tools.ts";
import { random } from "../../../disk/test/random.ts";
import { ContentBase } from "../../src/share/base-content.ts";

test("adjacent guest reads of one resident cluster need one content check", async (t) => {
	const { file } = await makeBase(random(46)), pack = await file.open();
	const base = await ContentBase.open(pack), c = base.next(0);
	assert.ok(c >= 0);
	const digest = t.mock.method(crypto.subtle, "digest");
	let original = -1;
	await base.load(c, (data) => {
		original = data[0]!;
		data[0] = original ^ 255;
	});
	for (let i = 0; i < 15; i++) {
		await base.load(c, (data) => assert.equal(data[0], original, "a reader changed the verified contents"));
	}
	assert.equal(digest.mock.callCount(), 1, "sixteen guest reads repeated the same verification");
});

test("concurrent readers share verification without sharing writable bytes", async (t) => {
	const { file } = await makeBase(random(47)), pack = await file.open();
	const base = await ContentBase.open(pack), c = base.next(0);
	const digest = t.mock.method(crypto.subtle, "digest");
	const seen: number[] = [];
	await Promise.all(Array.from({ length: 8 }, () => base.load(c, (data) => {
		seen.push(data[0]!);
		data[0] = data[0]! ^ 255;
	})));
	assert.equal(new Set(seen).size, 1);
	assert.equal(digest.mock.callCount(), 1, "concurrent requests repeated the same verification");
});

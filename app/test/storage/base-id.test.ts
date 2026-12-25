// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { openBase } from "../../src/in-place.ts";
import { savedFile } from "./base-file.ts";

test("the identity of a saved base distinguishes different block contents", async () => {
	const a = await openBase(await savedFile(1)), b = await openBase(await savedFile(2));
	await a.load(0, (data) => assert.ok(data.every((byte) => byte === 1)));
	await b.load(0, (data) => assert.ok(data.every((byte) => byte === 2)));
	assert.notEqual(a.id, b.id, "different disk contents need different base IDs");
});

test("saving the same base contents twice gives the same identity", async () => {
	const a = await openBase(await savedFile(3, "first.bunix"));
	const b = await openBase(await savedFile(3, "second.bunix"));
	assert.equal(a.id, b.id);
});

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { makeBase, openLayer } from "../../../disk/test/layer-tools.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { random } from "../../../disk/test/random.ts";
import type { About } from "../../src/envelope.ts";
import { writeOver } from "../../src/in-place.ts";

test("a failed layer flush releases the staged file before another save", async (t) => {
	const { file } = await makeBase(random(17));
	const layer = await openLayer(new ModelDir(), file, { create: true });
	let locked = false, written = 0, closed = false;
	const target = {
		async createWritable() {
			if (locked) throw new DOMException("busy", "NoModificationAllowedError");
			locked = true;
			return {
				async write(bytes: Uint8Array) { written += bytes.length; },
				async abort() { locked = false; },
				async close() { closed = true; locked = false; },
			};
		},
	};
	const full = new Error("flush failed");
	t.mock.method(layer, "flush", async () => { throw full; });
	const about: About = {
		saved: 1, machine: { id: "0".repeat(32), created: 1, memoryMiB: null },
		system: "debian", image: "0".repeat(64), release: "1".repeat(64),
	};
	try {
		await assert.rejects(writeOver(layer, target as unknown as FileSystemFileHandle, about, null, () => {}), (e) => e === full);
		assert.ok(written > 0, "the save staged the file");
		assert.equal(closed, false, "the original file stays in place");
		const next = await target.createWritable();
		await next.abort();
	} finally {
		layer.close();
	}
});

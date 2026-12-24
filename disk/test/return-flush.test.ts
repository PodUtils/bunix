// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { SegDevice } from "../src/device.ts";
import { SegDisk } from "../src/disk.ts";
import { BLOCK } from "../src/format.ts";
import { makeBase, openLayer, OPTS, SEGMENT, SIZE } from "./layer-tools.ts";
import { ModelDir } from "./model.ts";

for (const layered of [false, true]) {
	test("a flush covers the earlier held write on a " + (layered ? "layer" : "plain disk"), async () => {
		const dir = new ModelDir();
		const base = layered ? (await makeBase(() => 0)).file : null;
		const open = async (create: boolean) => {
			if (base) return openLayer(dir, base, { create });
			const plain = await SegDisk.open(dir.mount(), { ...OPTS, create });
			if (create) await plain.format({ size: SIZE, segment: SEGMENT });
			return plain;
		};
		const disk = await open(true), device = new SegDevice(disk);
		const read = disk.read.bind(disk), gate = Promise.withResolvers<void>();
		disk.read = async (...args) => { await gate.promise; await read(...args); };
		const bytes = new Uint8Array(512).fill(0xd9);
		device.hold.begin();
		const write = device.write(BLOCK + 512, [bytes]);
		const flush = device.flush();
		const confirmed = device.whenFlushed(0);
		device.hold.end();
		let acknowledged = false;
		void confirmed.then(() => { acknowledged = true; });
		await turn();
		const early = acknowledged;
		gate.resolve();
		await Promise.all([write, flush, confirmed]);
		dir.powerCut(() => 0);
		device.close();
		const reopened = await open(false);
		try {
			const got = new Uint8Array(bytes.length);
			await reopened.read(BLOCK + 512, [got]);
			assert.equal(Buffer.compare(got, bytes), 0, "the bytes covered by the flush must survive");
			assert.equal(early, false, "a flush must wait for earlier writes");
		} finally { reopened.close(); }
	});
}

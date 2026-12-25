// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { machine } from "./copy-fixture.ts";

test("a park cannot finish while a copy index close can still publish", async () => {
	const m = await machine(), closing = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
	try {
		await m.write(1, 0, 1);
		m.folder.beforeClose = async (name) => {
			if (!/^index-[ab]\.json$/.test(name)) return;
			closing.resolve();
			await resume.promise;
		};
		const update = m.storage.call("storage-copy-now", undefined);
		await closing.promise;
		let saved = false;
		const park = m.storage.parked().then(() => { saved = true; });
		await nextTurn();
		const early = saved;
		resume.resolve();
		await update.catch(() => {});
		await park;
		assert.equal(early, false, "a replacement worker could start while the old close was pending");
	} finally {
		resume.resolve();
		m.device.close();
	}
});

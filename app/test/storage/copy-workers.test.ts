// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { copiesIn } from "../../../disk/src/folder-copy.ts";
import { machine } from "./copy-fixture.ts";

test("two worker instances sharing a destination serialize publication", async (t) => {
	const a = await machine(), b = await machine();
	const closing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	let first: Promise<unknown> | undefined, second: Promise<unknown> | undefined;
	try {
		await a.write(1, 0, 1);
		await b.write(2, 0, 1);
		a.folder.beforeClose = async (name) => {
			if (name === "index-a.json") {
				closing.resolve();
				await release.promise;
			}
		};
		first = a.storage.call("storage-copy-now", undefined);
		await closing.promise;
		let readsDuringClose = 0;
		const get = a.folder.getFileHandle.bind(a.folder);
		const read = t.mock.method(a.folder, "getFileHandle", (...args: Parameters<typeof get>) => {
			readsDuringClose++;
			return get(...args);
		});
		await b.storage.call("storage-copy", { id: "second", dir: a.parent, about: {} });
		second = b.storage.call("storage-copy-now", undefined);
		void second.catch(() => {});
		await nextTurn();
		read.mock.restore();
		release.resolve();
		await first;
		const result = await second.then(() => "saved", (e: Error) => e.name);
		assert.equal(readsDuringClose, 0, "the other worker inspected an index that was still closing");
		assert.equal(result, "OtherCopyError", "the second disk must get a replacement question");
		const indexes = await copiesIn(a.dir);
		assert.equal(indexes.length, 1);
		assert.equal(indexes[0]!.seq, 1);
	} finally {
		release.resolve();
		await Promise.allSettled([first, second]);
		a.device.close();
		b.device.close();
	}
});

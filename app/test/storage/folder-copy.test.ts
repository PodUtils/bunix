// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { copiesIn, stageCopy } from "../../../disk/src/folder-copy.ts";
import { openDisk, switchDisk } from "../../../disk/src/home.ts";
import { ModelDir } from "../../../disk/test/model.ts";
import { machine } from "./copy-fixture.ts";

test("a copy reported as saved restores after a shared piece changes at the same time and length", async () => {
	const m = await machine();
	try {
		await m.write(1, 0, 224);
		await m.copy();
		await m.copy();
		const [latest, older] = await copiesIn(m.dir);
		assert.ok(latest && older);
		const oldNames = new Set(older.segments.flatMap((s) => s.pieces.map((p) => p.file)));
		const piece = latest.segments.flatMap((s) => s.pieces).find((p) => oldNames.has(p.file));
		assert.ok(piece, "both generations use this piece");
		const original = m.folder.files.get(piece.file)!;
		const bytes = new Uint8Array(await original.arrayBuffer());
		bytes[0] = bytes[0]! ^ 1;
		m.folder.files.set(piece.file, new File([bytes], piece.file, { lastModified: original.lastModified }));

		await m.write(2, 240, 1);
		const saved = await m.copy();
		const home = new ModelDir().home(), ref = { machine: "restored" };
		const staged = await stageCopy(home, ref, m.dir);
		assert.equal(staged.older, false);
		assert.equal(staged.index.saved, saved);
		await switchDisk(home, ref, staged.dir);
		const { disk } = await openDisk(home, { ...ref, size: 0 });
		try {
			const actual = new Uint8Array(disk.size);
			await disk.read(0, [actual]);
			assert.deepEqual(actual, m.expected);
		} finally {
			disk.close();
		}
	} finally {
		m.device.close();
	}
});

test("a copy preserves unrelated files with a checkpoint name or a swap name", async () => {
	const m = await machine();
	try {
		await m.write(1, 0, 1);
		await m.copy();
		const [index] = await copiesIn(m.dir);
		assert.ok(index);
		const mark = index.ckpt.file.split("-")[1];
		const name = `ckpt-${mark}-0-01234567.bin`;
		const names = [name, `${name}.crswap`, `${name}.1.crswap`];
		for (const n of names) m.folder.files.set(n, new File([`keep ${n}`], n));
		await m.copy();
		for (const n of names) assert.equal(await m.folder.files.get(n)?.text(), `keep ${n}`, n);
	} finally {
		m.device.close();
	}
});

test("a generated checkpoint name already on the drive keeps its original bytes", async (t) => {
	const m = await machine();
	try {
		await m.write(1, 0, 1);
		await m.copy();
		const [index] = await copiesIn(m.dir);
		assert.ok(index);
		const name = `ckpt-${index.ckpt.file.split("-")[1]}-${index.seq + 1}-00000000.bin`;
		m.folder.files.set(name, new File(["family notes"], name));
		t.mock.method(crypto, "getRandomValues", (b: Uint8Array) => b.fill(0));
		await m.storage.call("storage-copy-now", undefined).catch(() => {});
		assert.equal(await m.folder.files.get(name)?.text(), "family notes");
	} finally {
		m.device.close();
	}
});

test("disconnecting a copy waits for an index close already sent to the drive", { timeout: 10_000 }, async () => {
	const m = await machine();
	const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
	let disconnected = false, late = false;
	try {
		await m.write(1, 0, 1);
		m.folder.beforeClose = async (name) => {
			if (!/^index-[ab]\.json$/.test(name)) return;
			entered.resolve();
			await resume.promise;
			late = disconnected;
		};
		const update = m.storage.call("storage-copy-now", undefined);
		await entered.promise;
		const drop = m.storage.call("storage-copy", null).then(() => { disconnected = true; });
		await nextTurn();
		resume.resolve();
		await drop;
		await update.catch(() => {});
		assert.equal(late, false, "the drive published the index after disconnect returned");
		assert.ok(!m.notes.some((n) => n.what === "copy" && n.state === "done"));
	} finally {
		resume.resolve();
		m.device.close();
	}
});

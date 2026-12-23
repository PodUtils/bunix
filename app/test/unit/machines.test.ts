// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageOf, imageText, lockName, Machines, ramPath } from "../../src/machines.ts";
import { asRoot, MemDir, release } from "./fakes.ts";

const started = { at: 1, kernel: "7.3", cpus: 1, memoryMiB: 384 };
const free = async (_: string, work: () => Promise<void>) => work();

test("two machines share no place, no lock and no network address", async () => {
	const m = new Machines(asRoot(new MemDir())), { release: r } = await release();
	const a = await m.create({ release: r, system: "test" }), b = await m.create({ release: r, system: "test" });
	for (const get of [(x: typeof a) => x.id, (x) => x.mac, (x) => ramPath(x.id), (x) => lockName(x.id)] as ((x: typeof a) => string)[]) assert.notEqual(get(a), get(b));
	await m.proven(a, false, started);
	await m.proven(b, false, started);
	await m.remove(a.id);
	assert.deepEqual((await m.list()).map((x) => x.id), [b.id]);
});

test("a machine is there only when it was ready once, and a cut creation is removed", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), gone: string[] = [];
	m.onRemove = async (id) => void gone.push(id);
	const top = async () => root.dirs.get("machines")!;
	const a = await m.create({ release: r, system: "test" }), b = await m.create({ release: r, system: "test" }), busy = await m.create({ release: r, system: "test" });
	assert.deepEqual(await m.list(), []);
	await m.proven(a, false, started);
	// Another tab makes `busy` now.
	await m.sweep(async (id, work) => { if (id !== busy.id) await work(); });
	assert.deepEqual(gone, [b.id]);
	assert.equal((await m.get(busy.id))?.state, "making");
	assert.deepEqual((await m.list()).map((x) => x.id), [a.id]);
	// A directory without a record, and one of a newer page: nobody knows what is in them.
	const none = "c".repeat(32), newer = await m.create({ release: r, system: "test" });
	await (await (await top()).getDirectoryHandle(none, { create: true })).getFileHandle("x", { create: true });
	await m.save({ ...newer, format: 3 as 2 });
	await m.sweep(free);
	assert.ok((await top()).dirs.has(none) && (await top()).dirs.has(newer.id));
});

test("a removal that was cut goes on at the next visit, and an old page says that it is old", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), a = await m.proven(await m.create({ release: r, system: "test" }), false, started);
	m.onRemove = async () => { throw new Error("cut"); };
	await assert.rejects(m.remove(a.id), /cut/);
	assert.deepEqual(await m.list(), []);
	m.onRemove = async () => {};
	await m.sweep(free);
	assert.equal(root.dirs.get("machines")!.dirs.size, 0);
	const b = await m.create({ release: r, system: "test" });
	await m.save({ ...b, format: 1 as 2, state: "ready" });
	await assert.rejects(m.list(), { code: "release-old", machine: b.id });
});

test("a new release is proven, or the old one comes back and the new one is not tried again", async () => {
	const m = new Machines(asRoot(new MemDir())), one = await release(), two = await release({ kernel: "kernel 2" });
	const a = await m.proven(await m.create({ release: one.release, system: "test" }), false, started);
	let t = await m.tryRelease(a, two.release);
	assert.deepEqual([t.release, t.previous], [two.name, one.name]);
	assert.deepEqual([...await m.needs()].sort(), [...new Set([one.name, two.name, ...Object.keys(one.release.parts), ...Object.keys(two.release.parts)])].sort(), "both releases are kept during the trial");
	// The tab ends here: a new page finds both.
	assert.deepEqual((await m.release(a.id, "previous"))?.title, "kernel 1");
	t = await m.goBack((await m.get(a.id))!);
	assert.deepEqual([t.release, t.previous, t.refused], [one.name, null, two.name]);
	assert.equal((await m.release(a.id))?.title, "kernel 1");
	t = await m.proven(await m.tryRelease(t, two.release), false, started);
	assert.deepEqual([t.release, t.previous], [two.name, null]);
	assert.equal(await m.release(a.id, "previous"), null);
});

test("two trials in a row keep the release that worked", async () => {
	const m = new Machines(asRoot(new MemDir())), one = await release(), two = await release({ kernel: "2" }), three = await release({ kernel: "3" });
	const a = await m.proven(await m.create({ release: one.release, system: "test" }), false, started);
	await m.tryRelease(await m.tryRelease(a, two.release), three.release);
	assert.equal((await m.goBack((await m.get(a.id))!)).release, one.name);
});

test("a browser that cannot read its files is not an empty browser", async () => {
	const m = new Machines(async () => { throw Object.assign(new Error("the storage is broken"), { name: "UnknownError" }); });
	await assert.rejects(m.list(), /broken/);
	await assert.rejects(m.needs(), /broken/);
	assert.deepEqual(await new Machines(asRoot(new MemDir())).list(), []);
});

test("a record of a newer page is not read as an old one", async () => {
	const d = new MemDir(), m = new Machines(asRoot(d)), a = await m.create({ release: (await release()).release, system: "test" });
	await m.save({ ...a, format: 3 as 2 });
	await assert.rejects(m.list(), { code: "disk-unsupported" });
	await m.sweep(free).catch(() => {});
	assert.equal(d.dirs.get("machines")!.dirs.size, 1, "and it is not removed");
});

test("a disk says which image it lies on, or that it is not ours", () => {
	assert.equal(imageOf(imageText("a".repeat(64))), "a".repeat(64));
	for (const s of ["", "bunix image=x", "{}", '{"bunix":1,"image":"x"}']) assert.equal(imageOf(s), null);
});

test("a cut at any write of a new release leaves the old one, or a trial that knows the way back", async () => {
	for (const cut of ["release-", "machine.json"]) {
		const d = new MemDir(), m = new Machines(asRoot(d)), one = await release(), two = await release({ kernel: "kernel 2" });
		const a = await m.proven(await m.create({ release: one.release, system: "test" }), false, started), dir = d.dirs.get("machines")!.dirs.get(a.id)!, open = dir.getFileHandle.bind(dir);
		dir.getFileHandle = async (n, o) => {
			if (o?.create && n.startsWith(cut)) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
			return open(n, o);
		};
		await assert.rejects(m.tryRelease(a, two.release));
		dir.getFileHandle = open;
		const now = (await m.get(a.id))!;
		assert.deepEqual([now.release, now.previous, (await m.release(a.id))?.title], [one.name, null, "kernel 1"], cut);
	}
});

test("a record that cannot be read does not hide the other machines", async () => {
	const m = new Machines(asRoot(new MemDir())), { release: r } = await release();
	const a = await m.proven(await m.create({ release: r, system: "test" }), false, started), b = await m.create({ release: r, system: "test" });
	await m.save({ ...b, format: 3 as 2 });
	const bad: string[] = [];
	assert.deepEqual((await m.list((id) => bad.push(id))).map((x) => x.id), [a.id]);
	assert.deepEqual(bad, [b.id]);
});

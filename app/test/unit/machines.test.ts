// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { baseOf, baseText, lockName, Machines, ramPath, sameBase } from "../../src/machines.ts";
import { newSetup } from "../../src/setup/state.ts";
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
	t = (await m.goBack((await m.get(a.id))!))!;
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
	assert.equal((await m.goBack((await m.get(a.id))!))!.release, one.name);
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
	const base = { image: "a".repeat(64), layers: ["b".repeat(64), "c".repeat(64)] }, plain = { image: base.image, layers: [] };
	assert.deepEqual([baseOf(baseText(base)), baseOf(baseText(plain))], [base, plain]);
	assert.equal(baseText(plain), JSON.stringify({ bunix: 1, image: base.image }), "a disk without layers has the text that it always had");
	for (const s of ["", "bunix image=x", "{}", '{"bunix":1,"image":"x"}', JSON.stringify({ bunix: 1, ...base, layers: ["x"] }), JSON.stringify({ bunix: 1, ...base, layers: 7 })]) assert.equal(baseOf(s), null);
	assert.ok(sameBase(base, { ...base }) && !sameBase(base, plain) && !sameBase(base, { ...base, layers: base.layers.toReversed() }));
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

/** The drive is full: no file gets new content while `full()` is true. */
function fill(d: MemDir, full: () => boolean): void {
	const open = d.getFileHandle.bind(d);
	d.getFileHandle = async (n, o) => {
		if (o?.create && full()) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
		return open(n, o);
	};
}

test("a full drive: cut work is removed without a new file, one that cannot be removed does not hold up the others, and the user can erase a machine", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), make = () => m.create({ release: r, system: "test" });
	const cut = await make(), gone = await make(), stuck = await make(), ready = await m.proven(await make(), false, started), dirs = root.dirs.get("machines")!.dirs;
	await m.save({ ...gone, state: "gone" });
	for (const d of dirs.values()) fill(d, () => !dirs.get(ready.id) || dirs.get(ready.id)!.dirs.has("ram"));
	await dirs.get(ready.id)!.getDirectoryHandle("ram", { create: true });
	dirs.get(stuck.id)!.removeEntry = async () => { throw new Error("in use"); };
	const bad: string[] = [];
	await m.sweep(free, (id) => bad.push(id));
	assert.deepEqual([bad, [...dirs.keys()].sort()], [[stuck.id], [stuck.id, ready.id].sort()], `${cut.id} and ${gone.id} are gone`);
	await m.remove(ready.id);
	assert.deepEqual([...dirs.keys()], [stuck.id]);
});

test("a power cut that takes the file of a new release: the old one starts, and the new one is tried again", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), one = await release(), two = await release({ kernel: "kernel 2" }), none = async () => { throw new Error("no site"); };
	const a = await m.tryRelease(await m.proven(await m.create({ release: one.release, system: "test" }), false, started), two.release), files = root.dirs.get("machines")!.dirs.get(a.id)!.files;
	assert.equal((await m.startWith(a, none)).release.title, "kernel 2");
	// A file with the right name and other bytes is as good as none.
	files.set(`release-${two.name}.json`, new TextEncoder().encode("{}"));
	const s = await m.startWith(a, none);
	assert.deepEqual([s.release.title, s.record.release, s.record.previous, s.record.refused], ["kernel 1", one.name, null, null]);
	assert.deepEqual(await m.get(a.id), s.record);
	// Both are gone: the site has it, and the clean-up knows again what the machine needs.
	files.delete(`release-${one.name}.json`);
	await assert.rejects(m.needs());
	await assert.rejects(m.startWith(s.record, none), /no site/);
	assert.equal((await m.startWith(s.record, async (d) => (assert.equal(d, one.name), one.release))).release.title, "kernel 1");
	assert.ok((await m.needs()).has(Object.keys(one.release.parts)[0]!));
});

test("nothing writes to a machine that was erased", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), one = await release(), two = await release({ kernel: "kernel 2" });
	const a = await m.proven(await m.create({ release: one.release, system: "test" }), false, started);
	await m.remove(a.id);
	for (const late of [() => m.save(a), () => m.tryRelease(a, two.release), () => m.proven(a, true, started), () => m.made(a)]) await assert.rejects(late);
	assert.equal(root.dirs.get("machines")!.dirs.size, 0);
	assert.deepEqual(await m.list(), []);
});

test("a tab that lost its machine while it stood still changes and deletes nothing of the next owner", async () => {
	const root = new MemDir(), [m, other] = [new Machines(asRoot(root)), new Machines(asRoot(root))], one = await release(), two = await release({ kernel: "kernel 2" });
	const made = await m.proven(await m.create({ release: one.release, system: "test" }), false, started), a = (await m.enter(made.id))!;
	const b = await other.change((await other.enter(made.id))!, { memoryMiB: 1024 });
	for (const late of [() => m.change(a, { memoryMiB: 512 }), () => m.tryRelease(a, two.release), () => m.proven(a, true, started), () => m.remove(a.id, a)]) await assert.rejects(late, { code: "state" });
	assert.deepEqual(await m.get(a.id), b);
	assert.deepEqual((await m.release(a.id))?.title, "kernel 1");
	// A late change and the start of the next owner at the same moment: only one of the orders is possible.
	const [late, next] = await Promise.allSettled([other.change(b, { memoryMiB: 2048 }), m.enter(b.id)]);
	assert.equal(late.status, "fulfilled");
	assert.equal(next.status === "fulfilled" && next.value!.memoryMiB, 2048);
	// A full drive does not keep the user out.
	fill(root.dirs.get("machines")!.dirs.get(a.id)!, () => true);
	assert.equal((await m.enter(a.id))?.id, a.id);
	await other.remove(a.id).catch(() => {});
	assert.equal(await m.enter("d".repeat(32)), null);
});

const recipe = { format: 1 as const, system: "test", features: [], settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } };

test("a setup is private until its end: it goes on, it is in no list, and one write makes the machine ready", async () => {
	const m = new Machines(asRoot(new MemDir())), { release: r } = await release(), made = await m.create({ release: r, system: "test", name: "bunix-test-1-dev", setup: newSetup(recipe) });
	assert.deepEqual([(await m.list()).length, (await m.unfinished()).length], [0, 1]);
	await m.sweep(free);
	const a = (await m.enter(made.id))!;
	assert.notEqual(a.owner, made.owner);
	const b = await m.proven(await m.made(a), false, started);
	assert.equal(b.state, "making", "a prompt does not make it ready");
	const end = await m.finished(b);
	assert.deepEqual([end.state, (await m.get(made.id))?.setup, (await m.list())[0]?.name, (await m.unfinished()).length], ["ready", undefined, "bunix-test-1-dev", 0]);
});

test("a tab that lost a setup writes nothing over the finished machine, and deletes nothing", async () => {
	const m = new Machines(asRoot(new MemDir())), { release: r } = await release(), id = (await m.create({ release: r, system: "test", setup: newSetup(recipe) })).id;
	const late = (await m.enter(id))!, now = (await m.enter(id))!;
	await m.finished(now);
	await assert.rejects(m.change(late, { setup: { ...newSetup(recipe), state: "loading" } }), { code: "state" });
	await assert.rejects(m.finished(late), { code: "state" });
	await assert.rejects(m.remove(id, late), { code: "state" });
	assert.deepEqual([(await m.list()).length, (await m.get(id))?.setup], [1, undefined]);
	// The user deletes a setup: a late write of its own tab does not bring it back.
	const two = (await m.enter((await m.create({ release: r, system: "test", setup: newSetup(recipe) })).id))!;
	await m.remove(two.id, two);
	await assert.rejects(m.change(two, { setup: newSetup(recipe) }), { code: "state" });
	assert.equal(await m.get(two.id), null);
	assert.equal(await m.enter(two.id), null);
});

test("a deletion of a setup that was cut goes on, and nobody can enter it", async () => {
	const m = new Machines(asRoot(new MemDir())), { release: r } = await release(), a = await m.create({ release: r, system: "test", setup: newSetup(recipe) });
	m.onRemove = async () => { throw new Error("cut"); };
	await assert.rejects(m.remove(a.id, a), /cut/);
	assert.deepEqual([await m.enter(a.id), await m.unfinished()], [null, []]);
	m.onRemove = async () => {};
	await m.sweep(free);
	assert.equal(await m.get(a.id), null);
});

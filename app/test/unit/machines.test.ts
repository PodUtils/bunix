// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { imageOf, imageText, lockName, Machines, ramPath } from "../../src/machines.ts";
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
	await m.save({ ...newer, format: 2 as 1 });
	await m.sweep(free);
	assert.ok((await top()).dirs.has(none) && (await top()).dirs.has(newer.id));
});

test("a removal that was cut goes on at the next visit", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), a = await m.proven(await m.create({ release: r, system: "test" }), false, started);
	m.onRemove = async () => { throw new Error("cut"); };
	await assert.rejects(m.remove(a.id), /cut/);
	assert.deepEqual(await m.list(), []);
	m.onRemove = async () => {};
	await m.sweep(free);
	assert.equal(root.dirs.get("machines")!.dirs.size, 0);
});

test("a machine of the first test version is there with all that it needs, also in the middle of a trial, and gets the names of now", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), one = await release(), two = await release({ kernel: "kernel 2" }), id = "e".repeat(32);
	const dir = await (await root.getDirectoryHandle("machines", { create: true })).getDirectoryHandle(id, { create: true }), text = (o: object) => new TextEncoder().encode(JSON.stringify(o));
	dir.files.set("release.json", text(two.release));
	dir.files.set("previous.json", text(one.release));
	dir.files.set("machine.json", text({ format: 1, id, state: "ready", created: 1, used: 2, mac: "52:54:00:00:00:01", parent: null, system: "test", release: two.name, previous: one.name, refused: null, memoryMiB: null, started: null }));
	const [r] = await m.list();
	assert.deepEqual([r!.id, r!.format, r!.visits], [id, 1, { resumed: 0, started: 0 }]);
	assert.ok((await m.needs()).has(two.release.systems.test!.kernel));
	assert.equal((await m.startWith(id, async () => { throw new Error("no site"); })).release.title, "kernel 2");
	const back = (await m.goBack((await m.enter(id))!))!;
	assert.deepEqual([back.release, (await m.release(id))?.title], [one.name, "kernel 1"]);
	assert.deepEqual([...dir.files.keys()].sort(), ["machine.json", `release-${one.name}.json`].sort());
	assert.equal(JSON.parse(new TextDecoder().decode(dir.files.get("machine.json")!)).format, 1);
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
	// A record whose release is gone: nobody knows what it needs, so nothing may be removed.
	const dir = new MemDir(), lost = new Machines(asRoot(dir)), rec = await lost.create({ release: (await release()).release, system: "test" });
	dir.dirs.get("machines")!.dirs.get(rec.id)!.files.delete(`release-${rec.release}.json`);
	await assert.rejects(lost.needs(), /missing/);
	assert.deepEqual(await new Machines(asRoot(new MemDir())).list(), []);
});

test("a record of a newer page is not read as an old one", async () => {
	const d = new MemDir(), m = new Machines(asRoot(d)), a = await m.create({ release: (await release()).release, system: "test" });
	await m.save({ ...a, format: 2 as 1 });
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
	await m.save({ ...b, format: 2 as 1 });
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
	assert.equal((await m.startWith(a.id, none)).release.title, "kernel 2");
	// A file with the right name and other bytes is as good as none.
	files.set(`release-${two.name}.json`, new TextEncoder().encode("{}"));
	const s = await m.startWith(a.id, none);
	assert.deepEqual([s.release.title, s.record.release, s.record.previous, s.record.refused], ["kernel 1", one.name, null, null]);
	assert.deepEqual(await m.get(a.id), s.record);
	// Both are gone: the site has it, and the clean-up knows again what the machine needs.
	files.delete(`release-${one.name}.json`);
	await assert.rejects(m.needs());
	await assert.rejects(m.startWith(a.id, none), /no site/);
	assert.equal((await m.startWith(a.id, async (d) => (assert.equal(d, one.name), one.release))).release.title, "kernel 1");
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
	const root = new MemDir(), one = await release(), two = await release({ kernel: "kernel 2" });
	let owner = "a";
	const [m, other] = ["a", "b"].map((n) => new Machines(asRoot(root), undefined, async () => owner === n)) as [Machines, Machines];
	const made = await m.proven(await m.create({ release: one.release, system: "test" }), false, started), a = (await m.enter(made.id))!;
	// The other tab takes the lock in the middle of a change: the change ends first, and the next owner has it.
	const dir = root.dirs.get("machines")!.dirs.get(a.id)!, open = dir.getFileHandle.bind(dir);
	dir.getFileHandle = async (n, o) => {
		if (o?.create) owner = "b";
		await new Promise((r) => setTimeout(r, 5));
		return open(n, o);
	};
	const last = m.change(a, { memoryMiB: 768 }), b = await (async () => {
		while (owner !== "b") await new Promise((r) => setTimeout(r, 1));
		return other.enter(made.id);
	})();
	await last;
	assert.equal(b!.memoryMiB, 768);
	const now = await other.change(b!, { memoryMiB: 1024 });
	for (const late of [() => m.enter(a.id), () => m.change(a, { memoryMiB: 512 }), () => m.tryRelease(a, two.release), () => m.proven(a, true, started), () => m.remove(a.id)]) await assert.rejects(late, { code: "state" });
	assert.deepEqual(await m.get(a.id), now);
	assert.deepEqual((await m.release(a.id))?.title, "kernel 1");
	assert.equal(await other.enter("d".repeat(32)), null);
});

test("a full drive does not keep the user out of a machine", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), one = await release(), a = await m.proven(await m.create({ release: one.release, system: "test" }), false, started);
	fill(root.dirs.get("machines")!.dirs.get(a.id)!, () => true);
	assert.deepEqual(await m.enter(a.id), a);
	assert.equal((await m.startWith(a.id, async () => { throw new Error("no site"); })).release.title, "kernel 1");
});

test("a machine whose record cannot be read goes only if the user knows it", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), a = await m.proven(await m.create({ release: (await release()).release, system: "test" }), false, started), { files } = root.dirs.get("machines")!.dirs.get(a.id)!;
	files.set("machine.json", new TextEncoder().encode("{ half"));
	await assert.rejects(m.remove(a.id));
	await m.sweep(free);
	assert.equal(root.dirs.get("machines")!.dirs.size, 1);
	await m.remove(a.id, { broken: true });
	assert.equal(root.dirs.get("machines")!.dirs.size, 0);
});

test("a record that a power cut emptied is not cut work, and a new machine never takes a place that is there", async () => {
	const dir = new MemDir(), m = new Machines(asRoot(dir)), r = (await release()).release, a = await m.made(await m.create({ release: r, system: "test" })), files = dir.dirs.get("machines")!.dirs.get(a.id)!.files;
	files.set("machine.json", new Uint8Array(0));
	const bad: string[] = [];
	await m.create({ release: r, system: "test" });
	await m.sweep(async (_, work) => work());
	await assert.rejects(m.list((id) => bad.push(id)), { code: "disk-damaged" });
	assert.deepEqual(bad, [a.id]);
	assert.deepEqual([...dir.dirs.get("machines")!.dirs.keys()], [a.id], "only the machine that was never ready goes");
	await assert.rejects(m.create({ id: a.id, release: r, system: "test" }), { code: "state" });
});

const recipe = { format: 1 as const, system: "test", features: [], settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } };

test("a setup is private until its end: it goes on, it is in no list, and one write makes the machine ready", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), made = await m.create({ release: r, system: "test", name: "bunix-test-1-dev", setup: newSetup(recipe) });
	const files = () => [...root.dirs.get("machines")!.dirs.get(made.id)!.files.keys()].filter((n) => !n.startsWith("release-"));
	assert.deepEqual([(await m.list()).length, (await m.unfinished()).length], [0, 1]);
	assert.deepEqual(files(), ["setup.json"], "an older page of the site finds no machine.json, so it removes nothing");
	await m.sweep(free);
	const a = (await m.enter(made.id))!, b = await m.proven(await m.made(a), false, started);
	assert.equal(b.state, "making", "a prompt does not make it ready");
	const end = await m.finished(b);
	assert.deepEqual([end.state, (await m.get(made.id))?.setup, (await m.list())[0]?.name, (await m.unfinished()).length, files()], ["ready", undefined, "bunix-test-1-dev", 0, ["machine.json"]]);
});

test("a cut between the last two writes of a setup leaves a machine that is ready", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), a = await m.create({ release: r, system: "test", setup: newSetup(recipe) });
	const dir = root.dirs.get("machines")!.dirs.get(a.id)!, old = dir.files.get("setup.json")!, b = await m.finished(a);
	dir.files.set("setup.json", old);
	assert.deepEqual([(await m.list()).length, (await m.unfinished()).length, (await m.enter(a.id))?.state], [1, 0, "ready"]);
	await m.sweep(free);
	await m.proven(b, true, started);
	assert.ok(!dir.files.has("setup.json"), "the next change takes the old record away");
});

test("a tab that lost a setup writes nothing over the finished machine, and deletes nothing", async () => {
	let mine = true;
	const root = asRoot(new MemDir()), { release: r } = await release(), now = new Machines(root), late = new Machines(root, Date.now, async () => mine);
	const a = await late.create({ release: r, system: "test", setup: newSetup(recipe) });
	mine = false;
	await now.finished((await now.enter(a.id))!);
	await assert.rejects(late.change(a, { setup: { ...newSetup(recipe), state: "loading" } }), { code: "state" });
	await assert.rejects(late.finished(a), { code: "state" });
	await assert.rejects(late.remove(a.id), { code: "state" });
	assert.deepEqual([(await now.list()).length, (await now.get(a.id))?.setup], [1, undefined]);
	// The user deletes a setup: a late write of its own tab does not bring it back.
	const two = await now.create({ release: r, system: "test", setup: newSetup(recipe) });
	await now.remove(two.id);
	await assert.rejects(now.change(two, { setup: newSetup(recipe) }));
	assert.deepEqual([await now.get(two.id), await now.enter(two.id)], [null, null]);
});

test("a deletion of a setup that was cut goes on, and nobody can enter it", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), a = await m.create({ release: r, system: "test", setup: newSetup(recipe) });
	m.onRemove = async () => { throw new Error("cut"); };
	await assert.rejects(m.remove(a.id), /cut/);
	assert.deepEqual([await m.enter(a.id), await m.unfinished()], [null, []]);
	m.onRemove = async () => {};
	await m.sweep(free);
	assert.equal(await m.get(a.id), null);
	// A power cut left an empty record of a setup: nothing of the user is in it.
	const b = await m.create({ release: r, system: "test", setup: newSetup(recipe) });
	root.dirs.get("machines")!.dirs.get(b.id)!.files.set("setup.json", new Uint8Array(0));
	await m.sweep(free);
	assert.equal(root.dirs.get("machines")!.dirs.size, 0);
});

test("a setup that ended first is not deleted, and a full drive does not stop a deletion", async () => {
	const root = new MemDir(), m = new Machines(asRoot(root)), { release: r } = await release(), dirs = () => root.dirs.get("machines")!.dirs, make = () => m.create({ release: r, system: "test", setup: newSetup(recipe) });
	const a = await make();
	await m.finished(a);
	await assert.rejects(m.remove(a.id, { setup: true }), { code: "state" });
	assert.equal((await m.enter(a.id))?.state, "ready");
	// The mark "gone" does not fit on the drive, and then the tab ends in the middle of the deletion.
	const b = await make(), save = m.save;
	m.save = async () => { throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); };
	m.onRemove = async () => { throw new Error("cut"); };
	await assert.rejects(m.remove(b.id, { setup: true }), /cut/);
	m.save = save;
	m.onRemove = async () => {};
	assert.deepEqual([await m.enter(b.id), (await m.unfinished()).length], [null, 0], "nobody goes on with half a machine");
	await m.sweep(free);
	assert.deepEqual([...dirs().keys()], [a.id]);
	// Nobody can read the record now: nothing is deleted.
	const c = await make(), get = m.get;
	m.get = async () => { throw new Error("the drive does not answer"); };
	await assert.rejects(m.remove(c.id, { setup: true }), /does not answer/);
	m.get = get;
	assert.equal((await m.enter(c.id))?.state, "making");
});

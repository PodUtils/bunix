// SPDX-License-Identifier: 0BSD
// The controller of a machine without a browser: starts, new releases, and the end.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PROVE, REST } from "../../src/proof.ts";
import { release, settle } from "./fakes.ts";
import { FakeMachine, nameOn, world } from "./session-world.ts";

test("a pack that never arrives does not hold up the start, and one that does comes to the running machine", { timeout: 5000 }, async () => {
	const requested = Promise.withResolvers<void>(), deliver = Promise.withResolvers<void>(), added = Promise.withResolvers<void>();
	const w = await world({
		fetch: (get) => async (u, i) => {
			if (String(u).endsWith("a.wasm")) {
				requested.resolve();
				await deliver.promise;
			}
			return get(u, i);
		},
		setup: (machine) => {
			const add = machine.addPacks;
			machine.addPacks = (packs) => {
				add(packs);
				added.resolve();
			};
		},
	});
	await w.s.start();
	await requested.promise;
	assert.equal(w.s.state, "running");
	assert.deepEqual(w.made[0]!.packs, []);
	deliver.resolve();
	await added.promise;
	assert.equal(w.made[0]!.packs.length, 1);
});

test("a pack for another kernel is not even fetched", async () => {
	const asked: string[] = [], w = await world({ fetch: (get) => async (u, i) => (asked.push(String(u)), get(u, i)) });
	w.s.release.systems.test!.packAbi = "another";
	await w.s.start();
	await settle();
	assert.ok(!asked.some((u) => u.endsWith("a.wasm")));
	assert.equal(w.made[0]!.packs.length, 0);
});

test("a page with a newer protocol gives a machine the new release at its start", async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next });
	w.s.release.systems.test!.protocol--;
	await w.s.start();
	await w.at(1);
	assert.deepEqual([w.made.length, w.s.state, w.made[0]!.o.kernelId, w.s.record.previous], [1, "running", next.systems.test!.kernel, null]);
	// Without the site: try again later, and lose nothing.
	const off = await world();
	off.s.release.systems.test!.protocol--;
	await off.s.start();
	assert.deepEqual([off.made.length, off.s.state, off.events.at(-1)], [0, "failed", "fail content-offline"]);
});

test("a new kernel comes only at a clean end, and stays when the guest has answered", async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next }), name = await nameOn(next, w);
	await w.s.start();
	await settle();
	assert.equal((await w.record()).release, w.one.name, "the start uses the release of the machine");
	// A fault is no clean end.
	w.made[0]!.end("panic", 1);
	await w.at(2);
	assert.equal((await w.record()).release, w.one.name);
	w.made[1]!.end("halt", 2);
	await w.at(3);
	const r = await w.record();
	assert.deepEqual([r.release, r.previous, w.s.release.title], [name, null, "kernel 2"]);
	assert.equal(w.made.length, 3);
	assert.equal(w.made[2]!.o.kernelId, next.systems.test!.kernel);
});

for (const [what, setup, code] of [
	["does not start", (m) => (m.fail.open = "guest-fault"), "guest-fault"],
	["never answers", (m) => (m.bad.ready = "never"), "guest-silent"],
	["gives a wrong answer", (m) => (m.bad.ready = "silent"), "guest-silent"],
	["ends with a fault", (m) => { m.ready = new Promise(() => {}); setTimeout(() => m.end("panic", 1), 5); }, "guest-fault"],
	["ends during its start", (m) => queueMicrotask(() => m.end("panic", 1)), "guest-fault"],
] as [string, (m: FakeMachine) => void, string][]) test(`a new kernel that ${what} goes away, and is not tried again`, async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next, setup: (m, n) => { if (n === 2) setup(m); } }), name = await nameOn(next, w);
	await w.s.start();
	await settle();
	w.made[0]!.end("halt", 2);
	for (const end = performance.now() + 5000; w.made.length < 2 && performance.now() < end;) await settle(5);
	await settle(30);
	await w.host.pass(PROVE + 2000);
	await w.at(3);
	const r = await w.record();
	assert.deepEqual([r.release, r.previous, r.refused, w.s.state], [w.one.name, null, name, "running"]);
	assert.ok(w.events.includes(`went-back ${code}`), w.events.join(", "));
	w.made[2]!.end("halt", 2);
	await w.at(4);
	assert.equal(w.s.release.title, "kernel 1");
	assert.equal(w.made.length, 4);
});

test("no internet at the first start of a new kernel is no fault of it", async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next, setup: (m, n) => { if (n === 2) m.fail.open = "content-offline"; } });
	await w.s.start();
	await settle();
	w.made[0]!.end("halt", 2);
	await w.at(2, "failed");
	assert.deepEqual([w.s.state, (await w.record()).refused], ["failed", null]);
	assert.ok((await w.record()).previous, "the old release is still there");
});

test("a copy of the golden machine is used only when it has its own identity", async () => {
	let w = await world({ fresh: true, words: { golden: "golden" }, how: ["source"] });
	await w.s.start();
	await settle();
	assert.equal(w.made[0]!.ran[0], `--mac ${(await w.record()).mac} identity`);
	assert.equal(w.s.state, "running");
	// The guest has not said yet that its boot is complete. The user has a prompt, so the machine is one.
	w = await world({ fresh: true, how: ["booted"], setup: (m) => (m.bad.ready = "never") });
	await w.s.start();
	await settle();
	assert.equal((await w.record()).state, "ready");
	w = await world({ fresh: true, words: { golden: "golden" }, how: ["source"], setup: (m) => (m.bad.identity = "fault") });
	await w.s.start();
	await settle();
	assert.equal(w.s.state, "failed");
	assert.ok(w.made[0]!.did.includes("close"));
	assert.equal((await w.record()).state, "making", "and it is no machine");
});

test("a restart of the page starts again, a power off does not", async () => {
	const w = await world();
	await w.s.start();
	await settle();
	await w.s.restart(1024);
	assert.equal(w.made[0]!.ran.at(-1), "stop");
	w.made[0]!.end("halt", 0);
	await w.at(2);
	assert.equal(w.made.length, 2);
	assert.equal(w.made[1]!.o.boot!.memoryMiB, 1024);
	await w.s.powerOff();
	// A save of the last moments would match the disk, and each later start would end again.
	const dir = w.root.dirs.get("machines-2")!.dirs.get(w.s.record.id)!, tries: string[] = [], remove = dir.removeEntry.bind(dir);
	await dir.getDirectoryHandle("ram", { create: true });
	dir.removeEntry = async (n: string, o?: object) => {
		tries.push(n);
		// The worker that ended has the files for some more time.
		if (n === "ram" && tries.length < 3) throw Object.assign(new Error("in use"), { name: "NoModificationAllowedError" });
		return remove(n, o as never);
	};
	w.made[1]!.end("halt", 0);
	await w.at(2, "off");
	assert.deepEqual([w.made.length, w.s.state, dir.dirs.has("ram")], [2, "off", false]);
});

test("a page that ends while the machine opens or wakes saves it too, and asks for what is not saved", async () => {
	const w = await world(), asked: number[] = [];
	await w.s.start();
	await settle();
	const m = Object.assign(w.made[0]!, { saveNow: (ms: number) => asked.push(ms) > 0 });
	const each = (fn: () => boolean) => (["starting", "running", "saving", "asleep"] as const).map((state) => {
		w.s.state = state;
		return fn();
	});
	assert.deepEqual([each(() => w.s.saveNow(7)), asked], [[true, true, true, true], [7, 7, 7, 7]]);
	assert.deepEqual(each(() => w.s.unsaved), [true, true, true, false], "a program can go on by itself, also when nobody typed");
	assert.equal(w.made[0]!.used, 0, "nobody has used it: its first own writes wait");
	w.s.touched();
	assert.equal(w.made[0]!.used, 1);
	m.state = "suspended";
	assert.deepEqual(each(() => w.s.unsaved), [true, true, true, false], "a machine that is asleep is saved");
});

test("a file of a machine whose newest changes are not on its disk is written, and the page hears of it", async () => {
	for (const [answer, want] of [[true, true], [false, false], [null, false]] as const) {
		const w = await world();
		await w.s.start();
		await settle();
		const m = w.made[0]!;
		m.sync = async () => { if (answer === null) throw new Error("the drive has a fault"); return answer; };
		assert.deepEqual([await w.s.saveTo({} as never), m.did.includes("save-to")], [want, true], `sync says ${answer}`);
	}
});

test("a new release that waited while the machine was erased or moved is not written any more", { timeout: 5000 }, async () => {
	for (const erase of [true, false]) {
		const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next }), hold = w.s.o.content.hold.bind(w.s.o.content);
		const holding = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
		w.s.o.content.hold = async (fn) => {
			holding.resolve();
			await resume.promise;
			return hold(fn);
		};
		await w.s.start();
		await settle();
		w.made[0]!.end("halt", 0);
		await holding.promise;
		let ended = false;
		const end = w.s.end().then(() => (ended = true));
		await settle();
		assert.equal(ended, false, "the end waits for the write");
		const before = await w.record();
		if (erase) await w.machines.remove(before.id);
		resume.resolve();
		await end;
		assert.deepEqual(await w.machines.get(before.id), erase ? null : before);
		assert.equal((await w.machines.list()).length, erase ? 0 : 1);
		await assert.rejects(w.s.set({ memoryMiB: 512 }), { code: "state" });
	}
});

test("a new release that fails when the old one is gone ends with the fault, and not with start after start", async () => {
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next, setup: (m, n) => { if (n > 1) m.fail.open = "guest-fault"; } });
	await w.s.start();
	await settle();
	const read = w.machines.release.bind(w.machines);
	w.machines.release = async (id, which) => (which === "previous" ? null : read(id, which));
	w.made[0]!.end("halt", 2);
	await w.at(2, "failed");
	await settle(60);
	assert.deepEqual([w.made.length, w.s.state, w.events.filter((e) => e.startsWith("went-back"))], [2, "failed", []]);
});

test("the session ends while the kernel is on its way: no machine starts", async () => {
	let go: () => void = () => {};
	const w = await world({ fetch: (get) => async (u, i) => {
		if (String(u).endsWith("unkernel.wasm")) await new Promise<void>((r) => (go = r));
		return get(u, i);
	} });
	const start = w.s.start();
	await settle();
	w.s.end();
	go();
	await start;
	await settle();
	assert.deepEqual([w.made.length, w.s.state], [0, "gone"]);
});

test("after a return Linux gets one question, and the long one only when it tries a new release", async () => {
	const w = await world({ how: ["booted", "resumed"] }), asked = () => w.made.at(-1)!.ran.filter((x) => / (ready|resume)$/.test(` ${x}`)).map((x) => x.split(" ").at(-1));
	await w.s.start();
	await settle();
	assert.deepEqual(asked(), ["ready"], "a boot shows that the release is good");
	const { started, visits: v } = await w.record();
	await w.s.sleep();
	await w.s.start();
	await settle();
	assert.deepEqual([w.s.how, asked()], ["resumed", ["resume"]]);
	const r = await w.record();
	assert.deepEqual([r.visits, { ...r.started, at: 0 }], [{ ...v, resumed: v.resumed + 1 }, { ...started, at: 0 }], "what started at the boot stays known");
});

test("after the end nothing starts again: in a clean stop, in the first start, and in the way back from a new kernel", async () => {
	// The user turned Linux off or restarted it, and another tab took the machine at the same moment.
	const { release: next } = await release({ kernel: "kernel 2" }), w = await world({ newest: next });
	await w.s.start();
	await settle();
	w.made[0]!.end("halt", 2);
	w.s.end();
	await settle(60);
	assert.deepEqual([w.made.length, w.s.state], [1, "gone"]);

	const f = await world({ fresh: true }), made = f.machines.made.bind(f.machines);
	f.machines.made = async (r) => {
		f.s.end();
		return made(r);
	};
	await f.s.start();
	await settle(60);
	assert.equal(f.s.state, "gone");

	const b = await world({ newest: next, setup: (m, n) => { if (n === 2) m.fail.open = "guest-fault"; } }), back = b.machines.goBack.bind(b.machines);
	b.machines.goBack = async (r) => {
		b.s.end();
		return back(r);
	};
	await b.s.start();
	await settle();
	b.made[0]!.end("halt", 2);
	await b.at(2, "gone");
	assert.deepEqual([b.made.length, b.s.state], [2, "gone"]);
});

test("the rest of the image does not arrive after a trial: the machine runs on", async () => {
	const { release: newest } = await release({ kernel: "kernel 2" }), w = await world({ newest, setup: (m) => (m.fail["fetch-rest"] = "content-missing") });
	await w.s.start();
	await w.at(1);
	w.made[0]!.end("halt", 2);
	await w.at(2);
	await settle();
	assert.ok(w.made[1]!.did.includes("fetch-rest"));
	assert.equal(w.s.state, "running");
	assert.equal(w.made.length, 2);
	assert.ok(!w.events.some((e) => e.startsWith("went-back") || e.startsWith("fail")), w.events.join());
	assert.equal((await w.record()).previous, null);
});

test("a trial fails and the old release is gone: one fault, and no start without an end", async () => {
	const { release: newest } = await release({ kernel: "kernel 2" }), w = await world({ newest, setup: (m, n) => { if (n > 1) m.fail.open = "guest-fault"; } });
	w.machines.goBack = async (r) => r;
	await w.s.start();
	await w.at(1);
	w.made[0]!.end("halt", 2);
	await w.at(2, "failed");
	assert.deepEqual([w.made.length, w.events.filter((e) => e.startsWith("fail")), w.events.some((e) => e.startsWith("went-back"))], [2, ["fail guest-fault"], false]);
});

test("a guest that waits for one bad part of the image does not hold up the load of the others, and is no fault of a new release", async () => {
	const stuck = (m: FakeMachine) => {
		m.ready = new Promise(() => {});
		Object.assign(m.stats, { image: { stuckMs: 9000 } });
	};
	const w = await world({ setup: stuck });
	await w.s.start();
	await w.at(1);
	assert.ok(!w.made[0]!.did.includes("fetch-rest"), "the start goes first");
	await w.host.pass(REST + 1000);
	assert.equal(w.made[0]!.did.filter((x) => x === "fetch-rest").length, 1);

	// The guest gives up: the rest comes all the same.
	const g = await world({ setup: (m) => { m.ready = Promise.reject(new Error("no terminal server")); m.ready.catch(() => {}); } });
	await g.s.start();
	await g.at(1);
	assert.ok(g.made[0]!.did.includes("fetch-rest"));
	assert.equal(g.s.state, "running");

	const { release: next } = await release({ kernel: "kernel 2" }), t = await world({ newest: next, setup: (m, n) => { if (n === 2) stuck(m); } });
	await t.s.start();
	await t.at(1);
	t.made[0]!.end("halt", 2);
	await t.at(2);
	await t.host.pass(PROVE + 2000);
	assert.equal(t.s.state, "running");
	assert.ok(!t.events.some((e) => e.startsWith("went-back")), t.events.join());
	const r = await t.record();
	assert.ok(r.previous && !r.refused, "still on trial");
	assert.ok(t.made[1]!.did.includes("fetch-rest"));
});

test("the time without the network does not count for a new release, and the load begins also during the first start", async () => {
	const { release: next } = await release({ kernel: "kernel 2" });
	let answer: () => void = () => {};
	const t = await world({ newest: next, setup: (m, n) => { if (n === 2) { m.ready = new Promise((r) => (answer = r)); Object.assign(m.stats, { image: { stuckMs: 9000 } }); } } });
	await t.s.start();
	await t.at(1);
	t.made[0]!.end("halt", 2);
	await t.at(2);
	await t.host.pass(PROVE - 1000);
	// The network is back a moment before the end, and the guest needs some time more.
	Object.assign(t.made[1]!.stats, { image: { stuckMs: 0 } });
	await t.host.pass(PROVE / 2);
	assert.equal(t.made.length, 2, t.events.join());
	answer();
	await settle(30);
	const r = await t.record();
	assert.deepEqual([r.previous, t.s.state], [null, "running"]);

	// The guest of a copy needs the bad part before it has its name.
	const f = await world({ fresh: true, how: ["source"], setup: (m) => { m.bad.identity = "never"; } });
	void f.s.start();
	await f.at(1, "starting");
	await f.host.pass(REST + 1000);
	assert.equal(f.s.state, "starting");
	assert.equal(f.made[0]!.did.filter((x) => x === "fetch-rest").length, 1);
	f.s.end();
});

test("a session with a cold start uses no saved memory, and one without saves of its own writes none when the page closes", async () => {
	const w = await world({ session: { cold: true, auto: false } });
	await w.s.start();
	await settle();
	// A save from the middle of a shutdown would bring the shutdown back.
	assert.equal(w.made[0]!.o.fresh, true);
	assert.equal(w.s.saveNow(500), true, "nobody waits");
	await w.host.pass(200_000);
	assert.ok(!w.made[0]!.did.some((x) => ["freeze", "park", "compact", "suspend", "saveNow"].includes(x)), w.made[0]!.did.join(" "));
	const usual = await world();
	await usual.s.start();
	assert.ok(!usual.made[0]!.o.fresh);
});

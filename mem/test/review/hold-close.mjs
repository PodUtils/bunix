// SPDX-License-Identifier: 0BSD
// A close in the moments after a return, with a kernel that can save.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { CodedError } from "../../src/codes.ts";
import { FAILED, OLDER, SAVED } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

const block = new Uint8Array(4096).fill(37);

/**
 * A kernel that saves its memory as the SDK does. It cannot while a request of the disk is in flight: a program that waits for the disk does not
 * park, and the kernel says that after `PARK_MS`. To drop its caches, it writes to the disk first, as sync(2) does, and waits for that without an end.
 */
const PARK_MS = 100;
function saving(main) {
	const memory = new Uint8Array(1048576), state = { memory, busy: 0, released: 0, ran: [], dirty: false, saves: 0, refused: 0 };
	const write = main.write.bind(main), open = new Set();
	main.write = (off, views) => {
		state.busy++;
		const p = Promise.resolve(write(off, views)).finally(() => (state.busy--, open.delete(p)));
		open.add(p);
		return p;
	};
	return { state, kernel: {
		async snapshot({ commit, hold, dropCaches }) {
			if (dropCaches) {
				if (state.dirty) await main.write(4096, [block]);
				state.dirty = false;
				await Promise.all(open);
			}
			if (state.busy) {
				await new Promise((r) => setTimeout(r, PARK_MS));
				state.refused++;
				throw new CodedError("device-busy", "a request of the disk is in flight");
			}
			state.saves++;
			const sealed = main.snapshotSeal();
			await sealed.done;
			await commit({ memory, freeMap: undefined, disks: [sealed.state], input: new Uint8Array(0) }, new AbortController().signal);
			await hold();
			state.released++;
		},
		async exec(file) {
			state.ran.push(file);
			return { stdout: "", stderr: "", exitCode: 0 };
		},
	} };
}
async function memoryOf(w) {
	const again = await w.reopen();
	try {
		const bytes = new Uint8Array(1048576);
		await again.load(bytes, bytes.length);
		return { first: bytes[0], gen: again.meta().disks[0].gen, tookMs: again.meta().tookMs };
	} finally {
		again.close();
	}
}

test("a quiet guest gets a real save, and the one before it stays good meanwhile", { timeout: 10_000 }, async (t) => {
	const main = await savedDisk("main"), { state, kernel } = saving(main), w = await bootWorker(t, main, { kernel });
	// What a program did by itself since the return, and nobody typed.
	state.memory[0] = 93;
	assert.equal(await w.closeAnswer(), SAVED);
	assert.equal(main.snapshotState().gen, w.states[0].gen, "nothing has reached the disk, so both saves fit it");
	w.vm.close();
	{ const { first, gen } = await memoryOf(w); assert.deepEqual({ first, gen }, { first: 93, gen: w.states[0].gen }); }
});

test("a guest whose write waits cannot stand still: the save of before stays, and the page hears that", { timeout: 10_000 }, async (t) => {
	const main = await savedDisk("main"), { state, kernel } = saving(main), w = await bootWorker(t, main, { kernel });
	state.memory[0] = 93;
	const waits = Promise.resolve(main.write(0, [block]));
	assert.equal(await w.closeAnswer(), OLDER);
	w.vm.use();
	await turn();
	assert.equal(main.snapshotState().gen, w.states[0].gen, "no change passes after this answer");
	w.send({ t: "go-on" });
	await waits;
	assert.notEqual(main.snapshotState().gen, w.states[0].gen, "the user stayed, and Linux goes on");
	// Now it can stand still, and there is a save of now.
	assert.equal(await w.closeAnswer(), SAVED);
	w.vm.close();
	assert.equal((await memoryOf(w)).first, 93);
});

test("a guest with changes that no disk has yet gets a real save too", { timeout: 10_000 }, async (t) => {
	const main = await savedDisk("main"), { state, kernel } = saving(main), w = await bootWorker(t, main, { kernel });
	state.memory[0] = 93;
	state.dirty = true;
	assert.equal(await w.closeAnswer(), SAVED);
	assert.equal(main.snapshotState().gen, w.states[0].gen, "nothing has reached the disk");
	w.vm.close();
	{ const { first, gen } = await memoryOf(w); assert.deepEqual({ first, gen }, { first: 93, gen: w.states[0].gen }); }
});

test("the user stays while the save of the close still runs: Linux goes on at once", { timeout: 10_000 }, async (t) => {
	const main = await savedDisk("main"), { state, kernel } = saving(main), snapshot = kernel.snapshot, began = Promise.withResolvers();
	let waits;
	kernel.snapshot = (o) => {
		// A program writes in the moment in which the save begins.
		waits ??= Promise.resolve(main.write(0, [block]));
		began.resolve();
		return snapshot(o);
	};
	const w = await bootWorker(t, main, { kernel });
	void w.closeAnswer();
	await began.promise;
	const answer = w.ask("exec", { file: "/bin/true" });
	w.send({ t: "go-on" });
	await waits;
	assert.equal(state.refused, 0, "the program goes on now, and not when the kernel gives up");
	assert.equal((await answer).error, undefined);
	assert.deepEqual(state.ran, ["/bin/true"]);
	assert.equal(w.vm.frozen, false);
	assert.equal(await w.closeAnswer(), SAVED);
});

for (const [types, name] of [[true, "input that comes after the page went on is in the save of the next close"], [false, "without input the next close takes the same save"]])
	test(name, { timeout: 10_000 }, async (t) => {
		const main = await savedDisk("main"), { state, kernel } = saving(main), snapshot = kernel.snapshot, began = Promise.withResolvers(), go = Promise.withResolvers();
		let typed = 0;
		// The guest takes its input when it runs, and it does not run while it is saved.
		kernel.write = () => (typed = 94);
		kernel.snapshot = (o) => {
			state.memory[0] = typed;
			return snapshot({ ...o, commit: async (...a) => {
				began.resolve();
				await go.promise;
				return o.commit(...a);
			} });
		};
		const w = await bootWorker(t, main, { kernel });
		const first = w.closeAnswer();
		await began.promise;
		w.send({ t: "go-on" });
		if (types) w.send({ t: "write", data: new Uint8Array(1) });
		const next = w.closeAnswer();
		go.resolve();
		assert.equal(await first, FAILED, "the page did not end");
		assert.equal(await next, SAVED);
		assert.equal(state.saves, types ? 2 : 1);
		w.vm.close();
		assert.equal((await memoryOf(w)).first, types ? 94 : 0);
	});

test("where the browser can ask, a quick PC makes a whole save, and a slow one keeps the save of before", { timeout: 10_000 }, async (t) => {
	for (const [ms, answer] of [[400, SAVED], [2500, OLDER], [Infinity, OLDER]]) await t.test(`the save before took ${ms} ms`, async (t) => {
		const main = await savedDisk("main"), { state, kernel } = saving(main), w = await bootWorker(t, main, { kernel });
		assert.equal(w.vm.saveMs, Infinity, "nobody knows it after the first save of all");
		w.vm.saveMs = ms;
		state.memory[0] = 93;
		// A program has written, and that waits.
		const waits = Promise.resolve(main.write(0, [block]));
		assert.equal(await w.closeAnswer({ asks: true }), answer);
		w.send({ t: "go-on" });
		await waits;
		w.vm.close();
		if (answer !== SAVED) return;
		const { first, tookMs } = await memoryOf(w);
		assert.deepEqual([first, tookMs], [93, ms], "all of the guest is in the new save, and the next visit knows the time of the one before");
		assert.ok(w.vm.saveMs < 5000 && w.vm.saveMs !== ms, `and this one was timed too: ${w.vm.saveMs}`);
	});
});

test("an order that comes while the page ends waits until the page goes on", { timeout: 10_000 }, async (t) => {
	const main = await savedDisk("main"), { state, kernel } = saving(main), w = await bootWorker(t, main, { kernel });
	assert.equal(await w.closeAnswer(), SAVED);
	const answer = w.ask("exec", { file: "/bin/true" });
	// A look gets its answer.
	await w.ask("trace");
	for (let i = 0; i < 20; i++) await turn();
	assert.deepEqual(state.ran, [], "its result would be in no save");
	assert.equal(await w.closeAnswer(), SAVED, "a second close");
	assert.deepEqual(state.ran, []);
	w.send({ t: "go-on" });
	assert.equal((await answer).error, undefined);
	assert.deepEqual(state.ran, ["/bin/true"]);
	assert.equal(main.hold.on, false, "a program of the user ends the wait");
});

test("a close waits for an order that changes a disk beside the guest", { timeout: 10_000 }, async (t) => {
	const main = await savedDisk("main"), { kernel } = saving(main), go = Promise.withResolvers();
	const hooks = { looks: ["look"], changes: ["replace"], call: async (_vm, op) => {
		if (op !== "replace") return op;
		await go.promise;
		await main.disk.write(0, [block]);
		await main.disk.flush();
	} };
	const w = await bootWorker(t, main, { kernel, hooks });
	assert.equal((await w.ask("look")).value, "look");
	assert.equal(main.hold.on, true, "a look ends no wait");
	const order = w.ask("replace");
	let answer = null;
	const close = w.closeAnswer().then((n) => (answer = n));
	for (let i = 0; i < 20; i++) await turn();
	assert.equal(answer, null, "a save now would not fit the disk in a moment");
	go.resolve();
	await order;
	await close;
	assert.equal(answer, SAVED);
	const { gen } = main.snapshotState();
	w.vm.close();
	assert.equal((await memoryOf(w)).gen, gen);
});

test("a worker that is only renewed lets the guest write at once, but not while the page ends", { timeout: 10_000 }, async (t) => {
	await t.test("the page is in use", async (t) => {
		const w = await bootWorker(t, await savedDisk("main"), { message: { renews: true, closing: new Int32Array(new SharedArrayBuffer(4)) } });
		assert.equal(w.disks[0].hold.on, false);
	});
	await t.test("the page ends", async (t) => {
		const closing = new Int32Array(new SharedArrayBuffer(4)), main = await savedDisk("main"), { state, kernel } = saving(main);
		closing[0] = 1;
		const w = await bootWorker(t, main, { kernel, message: { renews: true, closing } });
		assert.equal(main.hold.on, true);
		const waits = Promise.resolve(main.write(0, [block]));
		assert.equal(await w.closeAnswer(), OLDER, "the save before the change of the worker is good");
		const t0 = performance.now();
		w.send({ t: "go-on" });
		await waits;
		assert.ok(performance.now() - t0 < 1000, "the page is in use, so nothing waits longer than the question");
		assert.equal(state.busy, 0);
	});
});

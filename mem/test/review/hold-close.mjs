// SPDX-License-Identifier: 0BSD
// A close in the moments after a return, with a kernel that can save.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { CodedError } from "../../src/codes.ts";
import { OLDER, SAVED } from "../../src/protocol.ts";
import { bootWorker, savedDisk } from "./hold-worker.mjs";

const block = new Uint8Array(4096).fill(37);

/** A kernel that saves its memory as the SDK does. It cannot while a request of the disk is in flight. */
function saving(main) {
	const memory = new Uint8Array(1048576), state = { memory, busy: 0, released: 0, ran: [] };
	const write = main.write.bind(main);
	main.write = (off, views) => {
		state.busy++;
		return Promise.resolve(write(off, views)).finally(() => state.busy--);
	};
	return { state, kernel: {
		async snapshot({ commit, hold }) {
			if (state.busy) throw new CodedError("device-busy", "a request of the disk is in flight");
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
		return { first: bytes[0], gen: again.meta().disks[0].gen };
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
	assert.deepEqual(await memoryOf(w), { first: 93, gen: w.states[0].gen });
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

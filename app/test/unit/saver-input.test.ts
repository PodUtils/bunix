// SPDX-License-Identifier: 0BSD
// Input of the user that comes while a save or a question to the machine is on its way.
import assert from "node:assert/strict";
import test from "node:test";
import { Saver, type Saved } from "../../src/saver.ts";

function fixture() {
	let syncs = 0;
	const ops = { checkpoint: async () => {} };
	const machine = {
		state: "running", stats: { saved: true },
		sync: async () => { syncs++; },
		freeze: async () => ({ bytes: 1 }), park: async () => ({ bytes: 1 }),
		resume: async () => {}, refresh: async () => ({ saved: true }),
	};
	const saver = new Saver({
		state: "running", host: { now: () => 100, view: { hidden: false } }, machine,
		ops, serial: (fn: () => unknown) => fn(), log() {},
	} as unknown as Saved);
	return { machine, ops, saver, syncs: () => syncs };
}

test("a save only covers the input present when it started", async () => {
	const { machine, saver, syncs } = fixture();
	const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<{ bytes: number }>();
	machine.freeze = () => { entered.resolve(); return finish.promise; };
	saver.typed();
	const saving = saver.keep("keep");
	await entered.promise;
	saver.typed();
	finish.resolve({ bytes: 1 });
	await saving;
	saver.look(true);
	assert.equal(syncs(), 1);
	assert.equal(saver.unsavedInput, true);
	await saver.keep("keep");
	assert.equal(saver.unsavedInput, false);
	saver.look(true);
	assert.equal(syncs(), 1);
});

test("a disk-valid stats response cannot certify input received during refresh", async () => {
	const { machine, saver } = fixture();
	const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<{ saved: boolean }>();
	machine.refresh = () => { entered.resolve(); return finish.promise; };
	const securing = saver.secure(0, 1);
	await entered.promise;
	saver.typed();
	finish.resolve({ saved: true });
	await assert.rejects(securing, { code: "snapshot-old" });
});

test("while the page ends, no save begins and no worker is replaced", async () => {
	const { machine, saver } = fixture(), did: string[] = [], m = machine as typeof machine & { ending: boolean; compact(): Promise<unknown> };
	m.compact = async () => { did.push("compact"); return { freeze: { bytes: 1 } }; };
	m.park = async () => { did.push("park"); return { bytes: 1 }; };
	m.ending = true;
	saver.typed();
	for (const step of ["renew", "park", "keep"] as const) await assert.rejects(saver.keep(step), { code: "save-cancelled" });
	assert.equal(await saver.watch(), null);
	assert.deepEqual([did, saver.unsavedInput], [[], true]);
	m.ending = false;
	await saver.keep("renew");
	assert.deepEqual([did, saver.unsavedInput], [["compact"], false], "the user stayed");
});

test("the page begins to end while the guest gets ready for a new worker: the new worker waits for the next time", async () => {
	const { machine, ops, saver } = fixture(), did: string[] = [], m = machine as typeof machine & { ending: boolean; compact(): Promise<unknown> };
	m.compact = async () => { did.push("compact"); return { freeze: { bytes: 1 } }; };
	saver.look(true);
	ops.checkpoint = async () => { m.ending = true; };
	await assert.rejects(saver.keep("renew"), { code: "save-cancelled" });
	assert.deepEqual(did, []);
});

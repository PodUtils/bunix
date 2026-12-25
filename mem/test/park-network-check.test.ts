// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import test from "node:test";
import { Saver, type Saved } from "../../app/src/saver.ts";
import { FakeHost, settle } from "../../app/test/unit/fakes.ts";

test("a delayed network check waits if its turn comes after the next park", async () => {
	const host = new FakeHost();
	let checks = 0, queue = Promise.resolve();
	const machine = { state: "running", park: async () => {
		machine.state = "parked";
		return { bytes: 1 };
	} };
	const session = { machine, host, state: "running", log() {},
		serial: (fn: () => Promise<unknown>) => queue.then(fn),
		ops: { checkpoint: async () => {}, resume: async () => { checks++; } },
	} as unknown as Saved;
	const saver = new Saver(session);
	saver.started();
	await saver.keep("park");
	host.time += 6 * 60_000;
	machine.state = "running";
	saver.woke(session.machine!, "network");

	// A save owns the session when the three-second timer expires.
	const held = Promise.withResolvers<void>();
	queue = held.promise;
	await host.pass(3000);
	machine.state = "parked";
	held.resolve();
	await settle();
	assert.equal(checks, 0, "maintenance must leave a parked guest alone");

	machine.state = "running";
	saver.woke(session.machine!, "event");
	await settle();
	assert.equal(checks, 1, "the next wake still needs the network check");
});

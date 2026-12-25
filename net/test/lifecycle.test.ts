// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { forward } from "../src/forward.ts";
import { guestNet } from "../src/guest.ts";
import { Guest, Memory } from "./memory.ts";
import { reset, Socket } from "./relay-double.ts";

test("only the documented relay closes give the guest EOF", async (t) => {
	reset();
	const transport = forward({ hosts: () => ["relay.invalid"], token: async () => Socket.good, resolve: async () => ({ addresses: [], ttl: 1 }) });
	const net = guestNet(transport);
	t.after(() => { net.close(); reset(); });
	for (const [code, reason] of [
		[1000, "relay stopping"], [1011, "idle timeout"], [1011, "target closed before sending anything"],
	] as const) {
		const guest = new Guest();
		const conn = net.connect({ host: "192.0.2.1", port: 22 }, guest);
		await guest.until(() => guest.log.includes("connect"));
		const drained = new Promise<void>((resolve) => { guest.onDrain = resolve; });
		conn.write(Uint8Array.of(1));
		await drained;
		assert.equal(conn.buffered, 0);
		Socket.all.at(-1)!.end(code, reason);
		await guest.until(() => guest.log.includes("end") || guest.error !== null);
		assert.deepEqual(guest.log, ["connect", "error"], `${code} ${reason}`);
		assert.equal(Socket.all.at(-1)!.got.length, 1);
	}
});

test("replacing the network releases 100 stalled readers and their windows", () => {
	const transport = new Memory(), net = guestNet(transport), guests: Guest[] = [];
	for (let i = 0; i < 100; i++) {
		const guest = new Guest(), conn = net.connect({ host: "192.0.2.1", port: 22 }, guest);
		guests.push(guest);
		transport.far[i]!.events.opened();
		conn.pause();
		transport.far[i]!.write(new Uint8Array(4096));
	}
	assert.equal(net.stats().held, 409600);
	net.close();
	net.close();
	assert.deepEqual(guests.map((g) => g.log), Array.from({ length: 100 }, () => ["connect", "error"]));
	assert.ok(transport.far.every((f) => f.reset));
	const { open, held, windows, unsent } = net.stats();
	assert.deepEqual({ open, held, windows, unsent }, { open: 0, held: 0, windows: 0, unsent: 0 });
});

test("a guest that stays paused through a day of sleep releases its pending close", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const memory = new Memory(), net = guestNet(memory), guest = new Guest();
	t.after(() => net.close());
	const conn = net.connect({ host: "192.0.2.1", port: 22 }, guest);
	const far = memory.far[0]!;
	far.events.opened();
	conn.pause();
	far.write(new Uint8Array(4096));
	far.events.closed(null);
	assert.deepEqual(guest.log, ["connect"]);
	t.mock.timers.tick(24 * 60 * 60 * 1000);
	assert.deepEqual(guest.log, ["connect", "error"]);
	assert.equal(net.stats().open, 0);
	assert.equal(net.stats().held, 0);
});

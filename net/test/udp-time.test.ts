// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { guestNet } from "../src/guest.ts";
import { NetError } from "../src/transport.ts";
import { Memory } from "./memory.ts";

const idle = 300_000;
const address = { host: "192.0.2.1", port: 53 };

test("wake releases a silent UDP flow before the background timer runs", (t) => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
	const memory = new Memory(), net = guestNet(memory);
	t.after(() => net.close());
	const events: string[] = [];
	const socket = net.udp(address, {
		onMessage: () => events.push("message"),
		onClose: (error) => events.push(error instanceof NetError ? error.code : "close"),
	});
	const far = memory.far[0]!;
	t.mock.timers.setTime(now + 86_400_000);
	net.wake();
	assert.deepEqual(events, ["ETIMEDOUT"]);
	assert.ok(far.reset);
	socket.send(Uint8Array.of(1));
	far.events.data(Uint8Array.of(2));
	far.events.closed(null);
	socket.close();
	net.close();
	t.mock.timers.tick(idle);
	assert.equal(far.got.length, 0);
	assert.deepEqual(events, ["ETIMEDOUT"]);
});

test("traffic in either direction extends only its own UDP flow", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	const memory = new Memory(), net = guestNet(memory);
	t.after(() => net.close());
	const ends: number[] = [], received: number[] = [];
	const sockets = [0, 1, 2].map((i) => net.udp({ ...address, port: address.port + i }, {
		onClose: () => ends.push(i),
		onMessage: (bytes) => received.push(bytes[0]!),
	}));
	t.mock.timers.tick(idle - 1);
	sockets[1]!.send(Uint8Array.of(11));
	memory.far[2]!.events.data(Uint8Array.of(22));
	t.mock.timers.tick(1);
	assert.deepEqual(ends, [0]);
	assert.deepEqual(received, [22]);
	assert.equal(memory.far[1]!.got.length, 1);
	t.mock.timers.tick(idle - 2);
	assert.deepEqual(ends, [0]);
	t.mock.timers.tick(1);
	assert.deepEqual(ends.sort(), [0, 1, 2]);
	assert.ok(memory.far.every((far) => far.reset));
});

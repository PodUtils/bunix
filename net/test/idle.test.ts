// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { wispBackend } from "unkernel";
import { guestNet, uplinks, wisp } from "../src/index.ts";
import { Memory } from "./memory.ts";

test("a configured relay with no channels schedules no network timers", (t) => {
	const interval = t.mock.method(globalThis, "setInterval");
	const timeout = t.mock.method(globalThis, "setTimeout");
	const net = guestNet(uplinks([{ name: "relay", transport: new Memory() }]));
	t.after(() => net.close());
	assert.deepEqual([interval.mock.callCount(), timeout.mock.callCount()], [0, 0]);
});

test("configuring Wisp leaves its sockets and timers asleep until the first connection", (t) => {
	let sockets = 0;
	const interval = t.mock.method(globalThis, "setInterval");
	const original = Object.getOwnPropertyDescriptor(globalThis, "WebSocketStream");
	Object.defineProperty(globalThis, "WebSocketStream", { configurable: true, value: class { constructor() { sockets++; } } });
	t.after(() => {
		if (original) Object.defineProperty(globalThis, "WebSocketStream", original);
		else Reflect.deleteProperty(globalThis, "WebSocketStream");
	});
	const timeout = t.mock.method(globalThis, "setTimeout");
	const way = wisp({ client: (s) => wispBackend(s), servers: "wss://relay.invalid", resolve: async () => ({ addresses: [], ttl: 1 }) });
	t.after(() => way.close());
	assert.equal(sockets, 0);
	assert.equal(timeout.mock.callCount(), 0);
	assert.equal(interval.mock.callCount(), 0);
});

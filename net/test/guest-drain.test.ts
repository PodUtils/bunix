// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { guestNet } from "../src/guest.ts";
import { NetError } from "../src/transport.ts";
import { Guest, Memory } from "./memory.ts";

const LIMIT = 300_000;
const target = { host: "192.0.2.1", port: 22 };

test("unread bytes expire while a quiet TCP connection stays open", t => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const transport = new Memory(), net = guestNet(transport);
	t.after(() => net.close());
	const readers = Array.from({ length: 100 }, () => new Guest());
	for (const [i, reader] of readers.entries()) {
		const connection = net.connect(target, reader);
		transport.far[i]!.events.opened();
		connection.pause();
		transport.far[i]!.write(Uint8Array.of(1));
	}
	const quiet = new Guest();
	net.connect(target, quiet).pause();
	transport.far[100]!.events.opened();
	t.mock.timers.tick(LIMIT - 1);
	assert.equal(net.stats().held, 100);
	for (const far of transport.far.slice(0, 100)) far.write(Uint8Array.of(2));
	t.mock.timers.tick(1);
	assert.deepEqual([net.stats().open, net.stats().held], [1, 0]);
	for (const reader of readers) {
		assert.deepEqual(reader.log, ["connect", "error"]);
		assert.equal((reader.error as NetError).code, "ECONNRESET");
	}
	assert.deepEqual(quiet.log, ["connect"]);
});

for (const event of ["wake", "resume"] as const) test(event + " checks a drain deadline before delayed timers", t => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const transport = new Memory(), net = guestNet(transport), reader = new Guest();
	t.after(() => net.close());
	const connection = net.connect(target, reader), far = transport.far[0]!;
	far.events.opened();
	connection.pause();
	far.write(Uint8Array.of(7));
	const error = new NetError("ETIMEDOUT", "the relay timed out");
	far.events.closed(error);
	t.mock.timers.setTime(Date.now() + 86_400_000);
	if (event === "wake") net.wake(); else connection.resume();
	t.mock.timers.tick(LIMIT);
	assert.equal(reader.error, error);
	assert.deepEqual(reader.log, ["connect", "error"]);
	assert.equal(reader.bytes, 0);
	assert.equal(net.stats().windows, 0);
});

test("reading part of the queue starts a fresh drain deadline", t => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	const transport = new Memory(), net = guestNet(transport), reader = new Guest();
	t.after(() => net.close());
	const connection = net.connect(target, reader), far = transport.far[0]!;
	far.events.opened();
	connection.pause();
	far.write(Uint8Array.of(1));
	far.write(Uint8Array.of(2));
	const receive = reader.onData.bind(reader);
	reader.onData = bytes => { receive(bytes); connection.pause(); };
	t.mock.timers.tick(LIMIT - 1);
	connection.resume();
	t.mock.timers.tick(2);
	assert.equal(reader.error, null);
	assert.equal(net.stats().held, 1);
	connection.resume();
	assert.equal(reader.bytes, 2);
	t.mock.timers.tick(LIMIT);
	assert.equal(net.stats().open, 1);
	assert.equal(net.stats().held, 0);
});

test("only pending input needs a drain timer", t => {
	const timer = t.mock.method(globalThis, "setTimeout");
	const clear = t.mock.method(globalThis, "clearTimeout");
	const transport = new Memory(), net = guestNet(transport), reader = new Guest();
	t.after(() => net.close());
	const connection = net.connect(target, reader), far = transport.far[0]!;
	far.events.opened();
	connection.pause();
	assert.equal(timer.mock.callCount(), 0);
	far.write(Uint8Array.of(1));
	far.write(Uint8Array.of(2));
	assert.equal(timer.mock.callCount(), 1);
	connection.resume();
	const handle = timer.mock.calls[0]!.result;
	assert.ok(clear.mock.calls.some(call => call.arguments[0] === handle));
	assert.equal(timer.mock.callCount(), 1);
	assert.equal(reader.bytes, 2);
});

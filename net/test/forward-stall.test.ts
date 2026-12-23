// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { forward } from "../src/forward.ts";
import { ticks } from "./memory.ts";
import { reset, Socket } from "./relay-double.ts";

afterEach(reset);
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

function open(credit: number) {
	const way = forward({ hosts: () => ["relay.invalid"], token: async () => Socket.good, resolve: async () => ({ addresses: [], ttl: 1 }) });
	const log: string[] = [];
	let got = 0, why: string | undefined;
	const channel = way.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, credit, {
		opened() { log.push("open"); }, data(bytes) { got += bytes.length; }, sent() {},
		ended() { log.push("end"); }, closed(error) { why = error?.why; log.push(error?.code ?? "close"); },
	});
	return { way, channel, log, get got() { return got; }, get why() { return why; } };
}

test("a silent relay that holds the last write through a day of sleep gives one reset", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	const n = open(1024);
	t.after(() => n.way.close());
	await flush();
	t.mock.timers.tick(2);
	await flush();
	assert.deepEqual(n.log, ["open"]);
	const socket = Socket.all[0]!;
	socket.stuck = true;
	n.channel.send(Uint8Array.of(1));
	n.channel.end();
	await flush();
	t.mock.timers.tick(24 * 60 * 60 * 1000);
	await flush();
	assert.deepEqual(n.log, ["open", "ECONNRESET"]);
	socket.go();
	await flush();
	assert.equal(Socket.all.length, 1);
	assert.deepEqual(n.log, ["open", "ECONNRESET"]);
});

test("a network change cancels 100 opening connections and the next network opens at once", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	Socket.frozen = true;
	const way = forward({ hosts: () => ["relay.invalid"], token: async () => Socket.good, resolve: async () => ({ addresses: [], ttl: 1 }) });
	const errors: string[] = [];
	for (let i = 0; i < 100; i++) way.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1024, {
		opened() {}, ended() {}, sent() {}, data() {}, closed: (e) => errors.push(e?.code ?? "close"),
	});
	await flush();
	assert.equal(Socket.pending, 10);
	way.close();
	await flush();
	assert.equal(errors.filter((e) => e === "ECONNRESET").length, 100);
	assert.equal(Socket.pending, 0);
	Socket.frozen = false;
	const next = open(1024);
	t.after(() => next.way.close());
	await flush();
	t.mock.timers.tick(2);
	await flush();
	assert.deepEqual(next.log, ["open"]);
	assert.equal(Socket.most, 10);
});

for (const mode of ["rejected", "pending"]) {
	test(`a ${mode} end write cannot give the guest a successful end`, async (t) => {
		Socket.endFrame = true;
		const n = open(1024);
		t.after(() => n.way.close());
		await ticks(20);
		const relay = Socket.all[0]!;
		n.channel.send(Uint8Array.of(1));
		await flush();
		relay.rejectWrites = mode === "rejected";
		relay.stuck = mode === "pending";
		n.channel.end();
		await flush();
		if (relay.left === null) relay.end(1000, "target closed");
		await flush();
		assert.deepEqual([...n.log], ["open", "ECONNRESET"]);
		relay.go();
	});
}

test("a rejected payload write reaches the guest while the relay is still open", async (t) => {
	const n = open(1024);
	t.after(() => n.way.close());
	await ticks(20);
	const relay = Socket.all[0]!;
	relay.rejectWrites = true;
	n.channel.send(Uint8Array.of(42));
	await flush();
	assert.deepEqual([...n.log], ["open", "ECONNRESET"]);
	assert.notEqual(relay.left, null);
	assert.equal(Socket.tries, 1);
});

test("wake resets an expired half-close before the background timer runs", async (t) => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
	const n = open(1024);
	t.after(() => n.way.close());
	await flush();
	t.mock.timers.tick(2);
	await flush();
	n.channel.send(Uint8Array.of(1));
	await flush();
	assert.deepEqual(Buffer.from(Socket.all[0]!.got), Buffer.from([1]));
	n.channel.end();
	t.mock.timers.setTime(now + 30_000);
	n.way.wake?.();
	assert.deepEqual([...n.log], ["open", "ECONNRESET"]);
	assert.equal(n.why, "no-half-close");
	t.mock.timers.tick(240_000);
	await flush();
	assert.deepEqual([...n.log], ["open", "ECONNRESET"]);
});

test("wake leaves a held answer for its reader and honors the full answer deadline", async (t) => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
	const n = open(1);
	t.after(() => n.way.close());
	await flush();
	t.mock.timers.tick(2);
	await flush();
	Socket.all[0]!.frame(Uint8Array.of(1, 2).buffer);
	await flush();
	assert.equal(n.got, 1);
	n.channel.end();
	t.mock.timers.setTime(now + 130_000);
	n.way.wake?.();
	assert.deepEqual([...n.log], ["open"]);
	n.channel.credit(1);
	assert.equal(n.got, 2);
	t.mock.timers.setTime(now + 251_000);
	n.way.wake?.();
	assert.deepEqual([...n.log], ["open"], "the last byte used all the credit");
	n.channel.credit(2);
	Socket.all[0]!.frame(Uint8Array.of(3).buffer);
	await flush();
	assert.equal(n.got, 3);
	t.mock.timers.setTime(now + 370_999);
	n.way.wake?.();
	assert.deepEqual([...n.log], ["open"]);
	t.mock.timers.setTime(now + 371_000);
	n.way.wake?.();
	assert.deepEqual([...n.log], ["open", "ECONNRESET"]);
	assert.equal(n.why, "no-half-close");
});

test("wake expires a day-old connection before a throttled timer runs", async (t) => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
	const n = open(1024);
	t.after(() => n.way.close());
	await flush();
	t.mock.timers.tick(2);
	await flush();
	assert.deepEqual([...n.log], ["open"]);
	t.mock.timers.setTime(now + 86_400_000);
	n.way.wake?.();
	assert.deepEqual([...n.log], ["open", "ECONNRESET"]);
});

test("closing a download keeps queued frames behind receive credit", async (t) => {
	const n = open(1);
	t.after(() => n.way.close());
	await ticks(20);
	const socket = Socket.all[0]!;
	for (let i = 0; i < 64; i++) socket.frame(new Uint8Array(4096).buffer);
	socket.end(1000, "target closed");
	await flush();
	assert.equal(n.got, 1);
	assert.ok(socket.queuedFrames >= 62, `${socket.queuedFrames} of 64 still queued`);
	assert.deepEqual(n.log, ["open"]);
	n.channel.credit(64 * 4096);
	await flush();
	assert.equal(n.got, 64 * 4096);
	assert.deepEqual(n.log, ["open", "end", "close"]);
});

test("end-frame negotiation reads the first message at zero credit", async (t) => {
	Socket.endFrame = true;
	const n = open(0);
	t.after(() => n.way.close());
	n.channel.end();
	await ticks(20);
	assert.deepEqual(Socket.all[0]!.texts, ['{"type":"end"}']);
});

test("payload fixes the protocol even if a later message looks like a hello", async (t) => {
	const n = open(1024);
	t.after(() => n.way.close());
	await ticks(20);
	const socket = Socket.all[0]!;
	socket.frame(Uint8Array.of(1).buffer);
	socket.frame('{"type":"hello","end":"frame"}');
	await flush();
	n.channel.end();
	await flush();
	assert.equal(n.got, 1);
	assert.deepEqual(socket.texts, []);
});

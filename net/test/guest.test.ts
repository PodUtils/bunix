// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { guestNet } from "../src/guest.ts";
import { uplinks } from "../src/uplinks.ts";
import { Budget, LEAST, RecvWindow } from "../src/window.ts";
import { NetError } from "../src/transport.ts";
import { Guest, Memory, ticks } from "./memory.ts";

const KIB = 1024;
const limits = { first: 256 * KIB, most: 4096 * KIB, total: 16384 * KIB };

test("a guest that does not read stops the far end at one window", async () => {
	const memory = new Memory(), net = guestNet(memory, { window: limits }), guest = new Guest();
	const conn = net.connect({ host: "192.0.2.1", port: 22 }, guest);
	const far = memory.far[0]!;
	far.events.opened();
	conn.pause();
	for (let i = 0; i < 1000; i++) far.write(new Uint8Array(64 * KIB));
	assert.equal(guest.bytes, 0);
	assert.equal(net.stats().held, limits.first);
	// The guest reads again: each byte comes, in order, and none is lost.
	conn.resume();
	await guest.until(() => guest.bytes === 1000 * 64 * KIB);
	assert.equal(net.stats().held, 0);
	net.close();
});

test("200 stalled connections stay in the budget", () => {
	const memory = new Memory(), net = guestNet(memory, { window: limits });
	for (let i = 0; i < 200; i++) {
		const conn = net.connect({ host: "192.0.2.1", port: 22 }, new Guest());
		conn.pause();
		for (let j = 0; j < 20; j++) memory.far[i]!.write(new Uint8Array(64 * KIB));
	}
	const { held, open } = net.stats();
	assert.equal(open, 200);
	assert.ok(held <= limits.total + 200 * LEAST, `${held} bytes held`);
	net.close();
});

test("the end of one side leaves the other side open", async () => {
	const memory = new Memory(), net = guestNet(memory), guest = new Guest();
	const conn = net.connect({ host: "192.0.2.1", port: 7 }, guest);
	const far = memory.far[0]!;
	far.events.opened();
	conn.write(new TextEncoder().encode("hi\n"));
	conn.end();
	assert.equal(far.ended, true);
	far.write(new TextEncoder().encode("got it"));
	assert.equal(guest.text, "got it");
	assert.deepEqual(guest.log, ["connect"]);
	far.end();
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
	await ticks();
	assert.equal(net.stats().open, 0);
	net.close();
});

test("the bytes keep their order when a credit brings the next ones at once", () => {
	let seed = 7;
	const random = (n: number) => (seed = seed * 48271 % 0x7fffffff) % n;
	const transport = new Memory(), backend = guestNet(transport, { window: { first: 65536, total: 1 << 20 } }), guest = new Guest();
	const conn = backend.connect({ host: "10.1.1.1", port: 5000 }, guest);
	let next = 0, wrong = 0, paused = false;
	guest.onData = (d) => {
		for (const byte of d) if (byte !== next++ % 251) wrong++;
		if (random(4)) return;
		paused = true;
		conn.pause();
	};
	const far = transport.far[0]!;
	far.events.opened();
	const all = Uint8Array.from({ length: 4 << 20 }, (_, i) => i % 251);
	for (let at = 0; at < all.length;) {
		const size = 1 + random(40_000);
		far.write(all.subarray(at, at + size));
		at += size;
		if (paused && !random(3)) {
			paused = false;
			conn.resume();
		}
	}
	for (let i = 0; i < 10_000 && next < all.length; i++) conn.resume();
	assert.deepEqual({ bytes: next, wrong }, { bytes: all.length, wrong: 0 });
});

test("the end comes after the held bytes", () => {
	const memory = new Memory(), net = guestNet(memory), guest = new Guest();
	const conn = net.connect({ host: "192.0.2.1", port: 7 }, guest);
	const far = memory.far[0]!;
	far.events.opened();
	conn.end();
	conn.pause();
	far.write(new Uint8Array(1000));
	far.end();
	assert.deepEqual(guest.log, ["connect"]);
	conn.resume();
	assert.equal(guest.bytes, 1000);
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
	net.close();
});

test("destroy after a good end does not reset; before it, it does", () => {
	const memory = new Memory(), net = guestNet(memory);
	const good = net.connect({ host: "192.0.2.1", port: 7 }, new Guest());
	memory.far[0]!.events.opened();
	memory.far[0]!.events.ended();
	good.write(new Uint8Array(10));
	good.end();
	good.destroy();
	assert.equal(memory.far[0]!.reset, false);
	const cut = net.connect({ host: "192.0.2.1", port: 7 }, new Guest());
	cut.destroy();
	assert.equal(memory.far[1]!.reset, true);
	assert.equal(net.stats().open, 0);
	net.close();
});

test("a refused connection gives its code", () => {
	const memory = new Memory(), net = guestNet(memory), guest = new Guest();
	net.connect({ host: "192.0.2.1", port: 7 }, guest);
	memory.far[0]!.events.closed(new NetError("ECONNREFUSED", "refused"));
	assert.deepEqual(guest.log, ["error"]);
	assert.equal((guest.error as NetError).code, "ECONNREFUSED");
	net.close();
});

test("an eager port connects at once, after connect() returned", async () => {
	const memory = new Memory(), net = guestNet(memory), guest = new Guest();
	net.connect({ host: "192.0.2.1", port: 443 }, guest);
	assert.deepEqual(guest.log, []);
	await ticks();
	assert.deepEqual(guest.log, ["connect"]);
	memory.far[0]!.events.opened();
	assert.deepEqual(guest.log, ["connect"]);
	net.close();
});

test("a transport with no flow control is cut at its limit", () => {
	const memory = new Memory(), net = guestNet(memory, { window: limits, excess: 1 << 20 }), guest = new Guest();
	memory.bounded = false;
	const conn = net.connect({ host: "192.0.2.1", port: 7 }, guest);
	conn.pause();
	const far = memory.far[0]!;
	for (let i = 0; i < 100 && !far.reset; i++) far.events.data(new Uint8Array(64 * KIB));
	assert.equal(far.reset, true);
	assert.deepEqual(guest.log, ["error"]);
	assert.equal(net.stats().held, 0);
	net.close();
});

test("UDP: datagrams both ways, and a refusal where there is no UDP", () => {
	const memory = new Memory(), net = guestNet(memory), got: string[] = [];
	const socket = net.udp({ host: "192.0.2.1", port: 123 }, { onMessage: (b) => got.push(`message ${b.length}`), onClose: (e) => got.push(`close ${(e as NetError)?.code}`) });
	socket.send(new Uint8Array(48));
	assert.equal(memory.far[0]!.got.length, 1);
	memory.far[0]!.events.data(new Uint8Array(48));
	socket.close();
	assert.equal(memory.far[0]!.reset, true);
	memory.udp = false;
	net.udp({ host: "192.0.2.1", port: 123 }, { onMessage() {}, onClose: (e) => got.push(`close ${(e as NetError).code}`) });
	assert.deepEqual(got, ["message 48", "close ECONNREFUSED"]);
	net.close();
});

test("a window grows when the round trip limits it, and gives back after a pause", () => {
	const budget = new Budget(limits.total);
	const w = new RecvWindow(limits, budget, 0);
	assert.equal(w.size, limits.first);
	let now = 0, open = w.size;
	for (let i = 0; i < 100; i++) {
		now += 1;
		open += w.take(64 * KIB, now, 100) - 64 * KIB;
		assert.ok(open >= 0 && open === w.open);
	}
	assert.equal(w.size, limits.most);
	assert.equal(budget.free, limits.total - limits.most);
	w.shrink();
	assert.equal(w.size, limits.first);
	for (let i = 0; i < 100; i++) w.take(64 * KIB, (now += 1000), 0);
	assert.equal(budget.free, limits.total - limits.first);
	w.close();
	assert.equal(budget.free, limits.total);
	const slow = new RecvWindow(limits, budget, 0);
	for (let i = 0; i < 100; i++) slow.take(64 * KIB, (now += 1000), 10);
	assert.equal(slow.size, limits.first);
});

test("the state of the link goes to the log", () => {
	const memory = new Memory(), lines: string[] = [], net = guestNet(memory, { log: (l) => lines.push(l) });
	memory.onLink!({ state: "down", rttMs: 0 });
	memory.onLink!({ state: "up", rttMs: 0 });
	assert.equal(lines.length, 2);
	net.close();
});

test("a rule with a name and a port holds for the connections of the guest", async () => {
	const ways = { a: new Memory(), b: new Memory() };
	const rules = [{ host: "git.example", port: 443, via: "b" }, { host: "ads.example", port: 443, via: "reject" }];
	for (const way of Object.values(ways)) for (const n of ["git.example", "www.example", "ads.example"]) way.names[`${n}/4`] = { addresses: ["192.0.2.80"], ttl: 60 };
	const net = guestNet(uplinks([{ name: "a", transport: ways.a }, { name: "b", transport: ways.b }], { rules: () => rules }), { eagerPorts: [] });
	const go = async (name: string, port: number) => {
		const guest = new Guest(), [host] = await net.lookup(name);
		net.connect({ host: host!, port }, guest);
		await ticks();
		return guest;
	};
	// The three names have one address, as on shared hosting.
	await go("git.example", 443);
	assert.deepEqual(ways.b.far.map((f) => f.target.host), ["git.example"]);
	await go("www.example", 443);
	assert.deepEqual([ways.a.far.map((f) => f.target.host), ways.b.far.length], [["192.0.2.80"], 1]);
	assert.equal(((await go("ads.example", 443)).error as NetError).code, "EACCES");
	await go("ads.example", 80);
	assert.equal(ways.a.far.length + ways.b.far.length, 3);
});

test("bytes for a target that is gone are a reset, and not silence", async () => {
	for (const late of [true, false]) {
		const memory = new Memory(), net = guestNet(memory), guest = new Guest(), conn = net.connect({ host: "192.0.2.1", port: 22 }, guest), far = memory.far[0]!;
		far.events.opened();
		far.events.ended();
		far.events.closed(null);
		assert.deepEqual(guest.log, ["connect", "end"]);
		if (late) conn.write(new Uint8Array(10));
		else conn.end();
		assert.deepEqual([guest.log.at(-1), (guest.error as NetError | null)?.code], late ? ["error", "ECONNRESET"] : ["close", undefined]);
		assert.equal(net.stats().open, 0);
	}
});

test("with no flow control, all stopped readers share one limit, and the fullest one goes", async () => {
	const memory = new Memory(), net = guestNet(memory, { window: limits, excess: 4 << 20 }), all: Guest[] = [];
	memory.bounded = false;
	for (let i = 0; i < 20; i++) {
		const guest = new Guest();
		all.push(guest);
		net.connect({ host: "192.0.2.1", port: 7 }, guest).pause();
		memory.far[i]!.events.opened();
	}
	for (let i = 0; i < 64; i++) memory.far[0]!.events.data(new Uint8Array(64 * KIB));
	assert.equal(all[0]!.error, null);
	for (let round = 0; round < 32; round++) for (const far of memory.far.slice(1)) far.events.data(new Uint8Array(64 * KIB));
	assert.equal((all.at(0)!.error as NetError | null)?.why, "slow-reader");
	const { held } = net.stats();
	assert.ok(held <= (4 << 20) + 20 * limits.first + 64 * KIB, `${held >> 20} MiB held`);
	net.close();
});

test("an error comes after the bytes in front of it to a guest that reads, and at once to one that writes", async () => {
	const start = () => {
		const memory = new Memory(), net = guestNet(memory), guest = new Guest(), conn = net.connect({ host: "192.0.2.1", port: 22 }, guest), far = memory.far[0]!;
		far.events.opened();
		conn.pause();
		far.write(new Uint8Array(1000));
		return { net, guest, conn, lose: () => far.events.closed(new NetError("ECONNRESET", "lost")) };
	};
	const reads = start();
	reads.lose();
	assert.deepEqual([reads.guest.bytes, reads.guest.log], [0, ["connect"]]);
	reads.conn.resume();
	assert.deepEqual([reads.guest.bytes, reads.guest.log], [1000, ["connect", "error"]]);
	// Its bytes wait: without the error it would wait with them for ever.
	const waits = start();
	waits.conn.write(new Uint8Array(10));
	waits.lose();
	assert.deepEqual(waits.guest.log, ["connect", "error"]);
	const writes = start();
	writes.lose();
	writes.conn.write(new Uint8Array(10));
	assert.deepEqual([writes.guest.log, writes.net.stats().open], [["connect", "error"], 0]);
});

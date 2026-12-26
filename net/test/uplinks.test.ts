// SPDX-License-Identifier: 0BSD
// Several ways out: the choice, the change when one is silent or fails, the
// rules, and what the page shows.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { fromBackend } from "../src/from-backend.ts";
import { guestNet } from "../src/guest.ts";
import { NetError, type ChannelEvents, type Target } from "../src/transport.ts";
import { uplinks, type Rule } from "../src/uplinks.ts";
import { Guest, Memory } from "./memory.ts";

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
function rig(names = ["a", "b"], more: { rules?: Rule[]; only?: string; tiers?: number[] } = {}) {
	const ways = Object.fromEntries(names.map((n) => [n, new Memory()])), lines: string[] = [];
	const net = uplinks(names.map((name, i) => ({ name, transport: ways[name]!, tier: more.tiers?.[i] })), {
		rules: () => more.rules ?? [], only: () => more.only ?? null, log: (l) => lines.push(l),
	});
	const backend = guestNet(net, { eagerPorts: [] });
	return { ways, net, lines, async connect(host = "192.0.2.1", port = 22) {
		const guest = new Guest(), conn = backend.connect({ host, port }, guest);
		await settle();
		return { guest, conn };
	} };
}
const count = (r: ReturnType<typeof rig>) => Object.values(r.ways).map((w) => w.far.length);
afterEach(() => mock.timers.reset());

test("a silent way: the next one starts beside it and carries the connection, once", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const r = rig(), { guest, conn } = await r.connect();
	conn.write(Buffer.from("hello"));
	assert.deepEqual(count(r), [1, 0]);
	mock.timers.tick(400);
	assert.deepEqual(count(r), [1, 1]);
	const [slow, fast] = [r.ways.a!.far[0]!, r.ways.b!.far[0]!];
	fast.events.opened();
	assert.deepEqual(r.net.state().map(s => s.state), ["ready", "ready"]);
	fast.write(Buffer.from("answer"));
	assert.deepEqual([slow.reset, slow.got.length, Buffer.concat(fast.got).toString()], [true, 0, "hello"]);
	assert.deepEqual(r.net.state().map(s => s.state), ["ready", "works"]);
	// The late answer of the slow one changes nothing.
	slow.events.opened();
	assert.deepEqual(r.net.state().map(s => s.state), ["ready", "works"]);
	assert.deepEqual([guest.log, guest.text], [["connect"], "answer"]);
});

test("a relay needs another reply after wake or after its last link goes idle", async () => {
	const r = rig(["a"]);
	const { conn, guest } = await r.connect();
	const way = r.ways.a!, peer = way.far[0]!;
	peer.events.opened();
	peer.write(Buffer.from("first"));
	assert.equal(r.net.state()[0]!.state, "works");

	r.net.wake!();
	assert.equal(r.net.state()[0]!.state, "ready");
	conn.write(Buffer.from("still connected"));
	assert.equal(Buffer.concat(peer.got).toString(), "still connected");
	assert.equal(r.net.state()[0]!.state, "ready");
	peer.write(Buffer.from("second"));
	assert.equal(r.net.state()[0]!.state, "works");
	assert.equal(guest.text, "firstsecond");

	conn.destroy();
	way.link = { state: "idle", rttMs: 0 };
	way.onLink!(way.link);
	assert.equal(r.net.state()[0]!.state, "ready");
	assert.deepEqual(count(r), [1]);
});

test("a way that fails gives the connection to the next one at once, and then gets no new ones", async () => {
	const r = rig(), { guest } = await r.connect();
	r.ways.a!.far[0]!.events.closed(new NetError("EHOSTUNREACH", "away"));
	r.ways.b!.far[0]!.events.opened();
	r.ways.b!.far[0]!.write(Buffer.from("answer"));
	assert.deepEqual(guest.log, ["connect"]);
	for (let i = 0; i < 30; i++) await r.connect();
	assert.deepEqual(count(r), [1, 31]);
	assert.deepEqual(r.net.state().map((s) => s.state), ["fails", "works"]);
	assert.match(r.lines.join("\n"), /way a: fails/);
});

test("a way that was out gets one connection later, with a good way soon beside it", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const r = rig();
	await r.connect();
	r.ways.a!.far[0]!.events.closed(new NetError("EHOSTUNREACH", "away"));
	r.ways.b!.far[0]!.events.opened();
	mock.timers.tick(10_000);
	await r.connect();
	await r.connect();
	assert.deepEqual(count(r), [2, 2], "one of the two looks at the way that was out");
	r.ways.b!.far[1]!.events.opened();
	mock.timers.tick(400);
	assert.deepEqual(count(r), [2, 3]);
	r.ways.a!.far[1]!.events.opened();
	r.ways.a!.far[1]!.write(Buffer.from("answer"));
	assert.equal(r.net.state()[0]!.state, "works");
});

test("a refused port is refused by each way, and no way is out for it", async () => {
	const r = rig();
	for (let i = 0; i < 3; i++) {
		const { guest } = await r.connect();
		for (const way of [r.ways.a!, r.ways.b!]) way.far[i]!.events.closed(new NetError("ECONNREFUSED", "no"));
		assert.equal((guest.error as NetError).code, "ECONNREFUSED");
	}
	assert.deepEqual(r.net.state().map((s) => s.state), ["ready", "ready"]);
});

test("parallel connections spread over ways of one tier, and not over the next tier", async () => {
	const r = rig(["a", "b", "own"], { tiers: [0, 0, 1] });
	for (let i = 0; i < 40; i++) {
		const before = count(r);
		await r.connect();
		const at = count(r).findIndex((n, k) => n > before[k]!);
		Object.values(r.ways)[at]!.far.at(-1)!.events.opened();
	}
	const [a, b, own] = count(r);
	assert.ok(a! >= 10 && b! >= 10 && own === 0, `${a} ${b} ${own}`);
});

test("rules and the choice of the user", async () => {
	const rules: Rule[] = [{ host: "ads.example", via: "reject" }, { host: ".corp.example", via: "b" }, { port: 22, via: "b" }];
	const r = rig(["a", "b"], { rules });
	const { guest } = await r.connect("ads.example", 443);
	assert.equal((guest.error as NetError).code, "EACCES");
	await r.connect("git.corp.example", 443);
	await r.connect("example.org", 22);
	await r.connect("example.org", 443);
	assert.deepEqual(count(r), [1, 2]);
	const fixed = rig(["a", "b"], { only: "b" }), one = await fixed.connect();
	fixed.ways.b!.far[0]!.events.closed(new NetError("EHOSTUNREACH", "away"));
	assert.deepEqual([count(fixed), (one.guest.error as NetError).code], [[0, 1], "EHOSTUNREACH"]);
});

test("UDP takes a way that carries it", async () => {
	const r = rig();
	r.ways.a!.udp = false;
	r.net.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, { opened() {}, data() {}, sent() {}, ended() {}, closed() {} });
	await settle();
	assert.deepEqual([r.net.udp, count(r)], [true, [0, 1]]);
	const way = r.ways.b!, socket = way.far[0]!;
	socket.events.opened();
	assert.equal(r.net.state()[1]!.state, "ready");
	socket.events.data(Buffer.from("reply"));
	assert.equal(r.net.state()[1]!.state, "works");
	way.link = { state: "down", rttMs: 0 };
	way.onLink!(way.link);
	assert.equal(r.net.state()[1]!.state, "fails");
	way.link = { state: "up", rttMs: 0 };
	way.onLink!(way.link);
	assert.equal(r.net.state()[1]!.state, "ready");
	socket.events.data(Buffer.from("another reply"));
	assert.equal(r.net.state()[1]!.state, "works");
});

test("bytes that the guest writes in the moment of the opening come after the earlier ones", async () => {
	const way = new Memory(), net = uplinks([{ name: "a", transport: way }]);
	const channel = net.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1000, {
		opened: () => channel.send(Buffer.from("B")), data() {}, sent() {}, ended() {}, closed() {},
	});
	channel.send(Buffer.from("A"));
	await settle();
	way.far[0]!.events.opened();
	assert.equal(Buffer.concat(way.far[0]!.got).toString(), "AB");
});

test("datagrams over a backend of unkernel leave the page", async () => {
	const sent: string[] = [];
	const backend = { lookup: async () => [], connect() { throw new Error("no TCP here"); }, udp: () => ({ send: (b: Uint8Array) => sent.push(Buffer.from(b).toString()), close() {} }) };
	const net = uplinks([{ name: "own", transport: fromBackend(backend as never) }]);
	const channel = net.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, { opened() {}, data() {}, sent() {}, ended() {}, closed() {} });
	channel.send(Buffer.from("question"));
	await settle();
	channel.send(Buffer.from("again"));
	assert.deepEqual(sent, ["question", "again"]);
});

test("no event comes after the end, and none from a way that lost", async () => {
	const log: string[] = [], inner: ChannelEvents[] = [];
	const way = (sync: boolean) => ({ ...new Memory(), link: { state: "up" as const, rttMs: 0 }, onLink: null, open: (_t: Target, _c: number, ev: ChannelEvents) => {
		inner.push(ev);
		return { send() {}, credit() {}, end() { if (sync) ev.closed(null); }, reset() {} };
	} });
	const net = uplinks([{ name: "a", transport: way(true) as never }]);
	const channel = net.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1, { opened: () => log.push("open"), data: () => log.push("data"), sent() {}, ended: () => log.push("end"), closed: () => log.push("close") });
	channel.end();
	await settle();
	inner[0]!.opened();
	inner[0]!.ended();
	assert.deepEqual(log, ["close"]);
});

test("after close() no way opens", async () => {
	const way = new Memory(), net = uplinks([{ name: "a", transport: way }]), log: string[] = [];
	const events = { opened() {}, data() {}, sent() {}, ended() {}, closed: (e: NetError | null) => log.push(e!.why!) };
	net.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1, events);
	net.close();
	net.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1, events);
	await settle();
	assert.deepEqual([way.far.length, log], [0, ["closed", "closed"]]);
});

test("a backend that refuses a datagram socket at once: the refusal comes after open()", async () => {
	const backend = { lookup: async () => [], connect() { throw new Error("no TCP here"); }, udp: (_a: unknown, ev: { onClose(e: Error | null): void }) => { ev.onClose(new Error("blocked")); return { send() {}, close() {} }; } };
	const log: string[] = [], way = fromBackend(backend as never);
	way.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, { opened: () => log.push("open"), data() {}, sent() {}, ended() {}, closed: () => log.push("close") });
	assert.deepEqual(log, []);
	await settle();
	assert.deepEqual([log, way.udp], [["close"], false]);
});

test("datagrams that start in the moment of close() do not open", async () => {
	const backend = { lookup: async () => [], connect() { throw new Error("no TCP here"); }, udp: () => ({ send() {}, close() {} }) }, log: string[] = [];
	const net = uplinks([{ name: "own", transport: fromBackend(backend as never) }]);
	net.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, { opened: () => log.push("open"), data() {}, sent() {}, ended() {}, closed: () => log.push("close") });
	await Promise.resolve();
	net.close();
	await settle();
	assert.deepEqual(log, ["close"]);
});

// SPDX-License-Identifier: 0BSD
// unkernel's Wisp client over sockets that can stop. The far end is a double
// of a Wisp server in memory, which obeys the backpressure of its socket.

import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { wispBackend } from "unkernel";
import { fromBackend, NetError, uplinks, wisp, type Transport } from "../src/index.ts";
import type { NetConnectionEvents } from "../src/unkernel.ts";
import { Guest, ticks } from "./memory.ts";

const CONNECT = 1, DATA = 2, CONTINUE = 3, CLOSE = 4;
const packet = (type: number, id: number, body: Uint8Array | number[] = []) => {
	const b = new Uint8Array(5 + body.length);
	b[0] = type;
	new DataView(b.buffer).setUint32(1, id, true);
	b.set(body, 5);
	return b;
};

/** One socket at the server. */
class Socket {
	static all: Socket[] = [];
	/** Set it to refuse new sockets, or to leave the questions of a probe with no answer. */
	static away = false;
	static mute = false;
	/** Set it for a server that never answers a new socket. */
	static frozen = false;
	opened: Promise<{ readable: ReadableStream; writable: WritableStream }>;
	closed: Promise<unknown>;
	hosts = new Map<number, string>();
	got = new Map<number, string>();
	sent = 0;
	done = false;
	#over!: () => void;
	#lost!: (error: Error) => void;
	#out: ReadableStreamDefaultController<ArrayBuffer> | null = null;
	#pull: (() => void) | null = null;

	constructor(_url?: string, options?: { signal?: AbortSignal }) {
		this.closed = new Promise<void>((resolve, reject) => [this.#over, this.#lost] = [resolve, reject]);
		this.closed.catch(() => {});
		if (Socket.frozen) {
			this.opened = new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("AbortError"))));
			this.opened.catch(() => {});
			return;
		}
		if (Socket.away) {
			this.opened = Promise.reject(new Error("refused"));
			this.opened.catch(() => {});
			return;
		}
		Socket.all.push(this);
		const readable = new ReadableStream<ArrayBuffer>({
			start: (c) => { this.#out = c; },
			pull: () => { this.#pull?.(); },
		}, { highWaterMark: 1 });
		const writable = new WritableStream<Uint8Array>({ write: (m) => this.#packet(new Uint8Array(m)) });
		this.opened = Promise.resolve({ readable, writable });
		this.#out!.enqueue(packet(CONTINUE, 0, [128, 0, 0, 0]).buffer);
	}

	#packet(m: Uint8Array): void {
		const id = new DataView(m.buffer).getUint32(1, true), body = Buffer.from(m.subarray(5));
		if (m[0] === CONNECT) {
			const host = body.subarray(3).toString();
			if (host !== "probe.invalid") this.hosts.set(id, host);
			else if (!Socket.mute) this.#out!.enqueue(packet(CLOSE, id, [0x42]).buffer);
		} else if (m[0] === DATA) this.got.set(id, (this.got.get(id) ?? "") + body.toString());
		else if (m[0] === CLOSE) this.hosts.delete(id);
	}

	id(host: string): number {
		return [...this.hosts].find(([, h]) => h === host)![0];
	}

	/** The link ends with no Close. */
	lose(): void {
		this.#lost(new Error("WebSocketError"));
		this.#out!.error(new Error("WebSocketError"));
	}

	/** Send `count` packets, each when the socket has room. */
	async stream(host: string, count: number, size = 1000): Promise<void> {
		const id = this.id(host);
		for (let i = 0; i < count && this.hosts.has(id); i++) {
			while (this.#out!.desiredSize! <= 0) await new Promise<void>((r) => { this.#pull = r; });
			this.#out!.enqueue(packet(DATA, id, new Uint8Array(size)).buffer);
			this.sent++;
		}
	}

	/** Room for 128 more packets. */
	more(host: string): void {
		this.#out!.enqueue(packet(CONTINUE, this.id(host), [128, 0, 0, 0]).buffer);
	}

	end(host: string, reason: number): void {
		this.#out!.enqueue(packet(CLOSE, this.id(host), [reason]).buffer);
	}

	close(): void {
		this.done = true;
		try { this.#out?.close(); } catch { /* It is closed. */ }
		this.#over();
	}
}
Object.assign(globalThis, { WebSocketStream: Socket });

const open: Transport[] = [];
function transport(lanes?: number, lines: string[] = []): Transport {
	const t = wisp({ client: (s) => wispBackend(s), servers: "ws://wisp.example/", lanes, resolve: async () => ({ addresses: [], ttl: 1 }), log: (l) => lines.push(l) });
	open.push(t);
	return t;
}
afterEach(() => {
	for (const t of open.splice(0)) t.close();
	Socket.all = [];
	Socket.away = Socket.mute = Socket.frozen = false;
	mock.timers.reset();
});

/** A guest over a transport with no NetStack: it gives credit only when told to. */
function connect(t: Transport, host: string, credit: number) {
	const guest = new Guest();
	const channel = t.open({ proto: "tcp", host, port: 80 }, credit, {
		opened: () => guest.onConnect(), data: (b) => guest.onData(b), sent: () => guest.onDrain(),
		ended: () => guest.onEnd(), closed: (e) => guest.onClose(e),
	});
	return { guest, channel };
}
const holder = (host: string) => Socket.all.find((s) => [...s.hosts.values()].includes(host))!;

test("a reader that stops gets its credit and no more, and its neighbour goes on", async () => {
	const t = transport(), slow = connect(t, "192.0.2.1", 5500);
	await slow.guest.until(() => slow.guest.log.length === 1);
	await ticks(5);
	const fast = connect(t, "192.0.2.2", 1e9);
	await fast.guest.until(() => fast.guest.log.length === 1);
	await ticks();
	assert.notEqual(holder("192.0.2.1"), holder("192.0.2.2"));
	void holder("192.0.2.1").stream("192.0.2.1", 1000);
	await holder("192.0.2.2").stream("192.0.2.2", 1000);
	await fast.guest.until(() => fast.guest.bytes === 1e6);
	assert.equal(slow.guest.bytes, 5500);
	assert.ok(holder("192.0.2.1").sent <= 10, `${holder("192.0.2.1").sent} packets sent`);
	slow.channel.credit(1e9);
	await slow.guest.until(() => slow.guest.bytes === 1e6);
	assert.equal(t.link.state, "up");
});

test("on a shared socket, a reader that stops too long ends, and the other goes on", async () => {
	const lines: string[] = [], t = transport(1, lines), slow = connect(t, "192.0.2.1", 1000), fast = connect(t, "192.0.2.2", 1e9);
	await fast.guest.until(() => fast.guest.log.length === 1);
	await ticks();
	assert.equal(Socket.all.length, 1);
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const server = Socket.all[0]!;
	void server.stream("192.0.2.1", 100);
	void server.stream("192.0.2.2", 1000);
	for (let i = 0; i < 50; i++) await Promise.resolve();
	mock.timers.tick(15_000);
	mock.timers.reset();
	await fast.guest.until(() => fast.guest.bytes === 1e6);
	assert.equal((slow.guest.error as NetError).code, "ECONNRESET");
	assert.equal(lines.length, 1);
});

test("a new connection gets its own socket when stopped readers hold up all others", async () => {
	const t = transport(1), slow = connect(t, "192.0.2.1", 1000);
	await slow.guest.until(() => slow.guest.log.length === 1);
	await ticks();
	void Socket.all[0]!.stream("192.0.2.1", 100);
	await slow.guest.until(() => slow.guest.bytes === 1000);
	const late = connect(t, "192.0.2.2", 1e9);
	await late.guest.until(() => late.guest.log.length === 1);
	await ticks();
	void holder("192.0.2.2").stream("192.0.2.2", 10);
	await late.guest.until(() => late.guest.bytes === 10_000);
	assert.equal(slow.guest.error, null);
	assert.notEqual(holder("192.0.2.1"), holder("192.0.2.2"));
});

test("a burst of connections opens few sockets at once, and later ones use more", async () => {
	const t = transport(), first = Array.from({ length: 40 }, (_, i) => connect(t, `192.0.2.${i}`, 1000));
	assert.equal(Socket.all.length, 6);
	for (const { guest } of first) await guest.until(() => guest.log.length === 1);
	await ticks();
	assert.deepEqual(Socket.all.reduce((n, s) => n + s.hosts.size, 0), 40);
	for (let i = 0; i < 40; i++) {
		connect(t, `198.51.100.${i}`, 1000);
		await ticks();
	}
	assert.equal(Socket.all.length, 16);
});

test("a connection waits while the server is away", async () => {
	Socket.away = true;
	const t = transport(), states: string[] = [];
	t.onLink = (l) => states.push(l.state);
	const { guest, channel } = connect(t, "192.0.2.1", 1000);
	channel.send(new TextEncoder().encode("early"));
	await ticks(300);
	assert.deepEqual(guest.log, []);
	Socket.away = false;
	await guest.until(() => guest.log.length === 1);
	await ticks();
	assert.equal([...Socket.all[0]!.got.values()].join(), "early");
	assert.deepEqual(states, ["connecting", "down", "up"]);
});

test("the reasons of the server, the end, and a lost socket", async () => {
	const t = transport(), names = ["192.0.2.1", "192.0.2.2", "192.0.2.3"], all = names.map((n) => connect(t, n, 1e6));
	for (const { guest } of all) await guest.until(() => guest.log.length === 1);
	await ticks();
	holder(names[0]!).end(names[0]!, 0x44);
	holder(names[1]!).end(names[1]!, 0x02);
	await all[1]!.guest.until(() => all[1]!.guest.log.length === 3);
	assert.equal((all[0]!.guest.error as NetError).code, "ECONNREFUSED");
	assert.deepEqual(all[1]!.guest.log, ["connect", "end", "close"]);
	holder(names[2]!).close();
	await all[2]!.guest.until(() => all[2]!.guest.log.length === 2);
	assert.equal((all[2]!.guest.error as NetError).code, "ECONNRESET");
});

test("after a sleep, a socket that gives no answer closes, and one that answers stays", async () => {
	const t = transport(), { guest } = connect(t, "192.0.2.1", 1e6);
	await guest.until(() => guest.log.length === 1);
	mock.timers.enable({ apis: ["setTimeout"] });
	t.wake!();
	await new Promise((r) => setImmediate(r));
	mock.timers.tick(8000);
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(guest.log, ["connect"]);
	Socket.mute = true;
	t.wake!();
	await new Promise((r) => setImmediate(r));
	mock.timers.tick(8000);
	mock.timers.reset();
	await guest.until(() => guest.log.length === 2);
	assert.equal((guest.error as NetError).code, "ECONNRESET");
});

test("the last Wisp stream releases its used and spare sockets after one idle minute", async () => {
	mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.now() });
	const t = transport(2), conn = connect(t, "192.0.2.1", 4096);
	for (let i = 0; i < 100; i++) await Promise.resolve();
	assert.deepEqual([...conn.guest.log], ["connect"]);
	assert.equal(Socket.all.length, 2);
	conn.channel.reset();
	mock.timers.tick(60_001);
	for (let i = 0; i < 100; i++) await Promise.resolve();
	assert.ok(Socket.all.every((s) => s.done));
	assert.equal(t.link.state, "idle");
});

test("datagrams go out through the ways of the page", async () => {
	const sent: string[] = [];
	const client = (s: string | readonly string[]) => ({ ...wispBackend(s as string), udp: () => ({ send: (b: Uint8Array) => { sent.push(Buffer.from(b).toString()); }, close() {} }) });
	const own = wisp({ client: client as never, servers: "ws://wisp.example/", resolve: async () => ({ addresses: [], ttl: 1 }) });
	open.push(own);
	const channel = uplinks([{ name: "own", transport: own }]).open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, { opened() {}, data() {}, sent() {}, ended() {}, closed() {} });
	channel.send(Buffer.from("question"));
	await ticks(5);
	assert.deepEqual(sent, ["question"]);
});

test("a server that takes the socket and says nothing: the connection ends in time", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	Socket.frozen = true;
	const { guest } = connect(transport(), "192.0.2.1", 1000);
	for (let i = 0; i < 40; i++) {
		mock.timers.tick(1000);
		for (let k = 0; k < 20; k++) await Promise.resolve();
	}
	assert.equal((guest.error as NetError | null)?.code, "EHOSTUNREACH");
});

test("the time for an opening holds over all sockets, and close() tells those that wait", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const step = async (s: number) => { for (let i = 0; i < s; i++) { mock.timers.tick(1000); for (let k = 0; k < 20; k++) await Promise.resolve(); } };
	Socket.frozen = true;
	const t = transport(), one = connect(t, "192.0.2.1", 1000);
	await step(15);
	assert.equal((one.guest.error as NetError | null)?.code, "EHOSTUNREACH");
	const two = connect(t, "192.0.2.2", 1000);
	await step(1);
	t.close();
	await step(1);
	assert.deepEqual(two.guest.log, ["error"]);
});

test("a socket with datagrams alone stays open", async () => {
	const client = (s: string | readonly string[]) => ({ ...wispBackend(s as string), udp: () => ({ send() {}, close() {} }) });
	const own = wisp({ client: client as never, servers: "ws://wisp.example/", resolve: async () => ({ addresses: [], ttl: 1 }) }), log: string[] = [];
	open.push(own);
	Socket.frozen = true;
	const events = { opened: () => log.push("open"), data() {}, sent() {}, ended() {}, closed: () => log.push("close") };
	const early = own.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, events);
	await ticks(5);
	assert.deepEqual(log, [], "a socket that is not open takes no datagrams");
	early.reset();
	own.close();
	Socket.frozen = false;
	const next = wisp({ client: client as never, servers: "ws://wisp.example/", resolve: async () => ({ addresses: [], ttl: 1 }) });
	open.push(next);
	next.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, events);
	await ticks(5);
	next.wake!();
	await ticks(5);
	assert.deepEqual([log, Socket.all.some((s) => s.done)], [["open"], false]);
});

test("datagrams on a socket that never opens hear of it, and they do not let a stopped reader hold them", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const step = async (s: number) => { for (let i = 0; i < s; i++) { mock.timers.tick(1000); for (let k = 0; k < 30; k++) await Promise.resolve(); } };
	const client = (s: string | readonly string[]) => ({ ...wispBackend(s as string), udp: () => ({ send() {}, close() {} }) }), log: string[] = [];
	const own = wisp({ client: client as never, servers: "ws://wisp.example/", lanes: 1, resolve: async () => ({ addresses: [], ttl: 1 }) });
	open.push(own);
	const events = { opened: () => log.push("open"), data() {}, sent() {}, ended() {}, closed: () => log.push("close") };
	Socket.frozen = true;
	own.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, events);
	await step(11);
	assert.deepEqual(log, ["close"]);
	Socket.frozen = false;
	const slow = connect(own, "192.0.2.1", 1000);
	await step(1);
	own.open({ proto: "udp", host: "192.0.2.1", port: 53 }, 0, events);
	void holder("192.0.2.1").stream("192.0.2.1", 5);
	await step(17);
	assert.equal((slow.guest.error as NetError | null)?.why, "slow-reader");
});

test("a target that closes while an upload waits for credit is a reset", async () => {
	const t = transport(), { guest, channel } = connect(t, "192.0.2.1", 1000);
	await guest.until(() => guest.log.length === 1);
	// The server takes 128 packets of 64 KiB before it gives more credit.
	for (let i = 0; i < 200; i++) channel.send(new Uint8Array(64 * 1024));
	await ticks(5);
	holder("192.0.2.1").end("192.0.2.1", 2);
	await guest.until(() => guest.log.length > 1);
	assert.deepEqual([guest.log, (guest.error as NetError | null)?.code], [["connect", "error"], "ECONNRESET"]);
});

test("a backend that closes well with bytes of the guest on their way is a loss", async () => {
	let ev!: NetConnectionEvents;
	const conn = { write() {}, end() {}, destroy() {}, pause() {}, resume() {}, buffered: 0 }, log: string[] = [];
	const way = fromBackend({ lookup: async () => [], connect: (_a, e) => { ev = e; return conn; } });
	for (const left of [5, 0]) {
		conn.buffered = left;
		way.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1, { opened() {}, data() {}, sent() {}, ended() {}, closed: (e) => log.push(e?.code ?? "close") }).send(new Uint8Array(5));
		ev.onClose(null);
	}
	assert.deepEqual(log, ["ECONNRESET", "close"]);
});

test("a lost socket is seen while its reader is stopped, and a finished answer waits for a slow reader", async () => {
	const t = transport(1), { guest, channel } = connect(t, "192.0.2.1", 1000);
	await guest.until(() => guest.log.length === 1);
	void holder("192.0.2.1").stream("192.0.2.1", 5);
	await ticks(5);
	holder("192.0.2.1").lose();
	await ticks(5);
	assert.notEqual(t.link.state, "up");
	channel.reset();
	const two = connect(t, "192.0.2.2", 1000);
	await two.guest.until(() => two.guest.log.length === 1);
	mock.timers.enable({ apis: ["setTimeout"] });
	two.channel.end();
	void holder("192.0.2.2").stream("192.0.2.2", 3).then(() => holder("192.0.2.2").end("192.0.2.2", 2));
	for (let k = 0; k < 200; k++) await Promise.resolve();
	two.channel.credit(1500);
	for (let k = 0; k < 200; k++) await Promise.resolve();
	mock.timers.tick(130_000);
	two.channel.credit(10_000);
	mock.timers.reset();
	await two.guest.until(() => two.guest.log.length > 1);
	assert.deepEqual([two.guest.bytes, two.guest.log], [3000, ["connect", "end", "close"]]);
});

test("the time after the end of the guest does not count while its lane is stopped or its upload goes on", async () => {
	const t = transport(1), slow = connect(t, "192.0.2.1", 1000);
	await slow.guest.until(() => slow.guest.log.length === 1);
	const flush = async () => { for (let k = 0; k < 300; k++) await Promise.resolve(); };
	mock.timers.enable({ apis: ["setTimeout"] });
	// An upload of 200 packets: the server gives credit for 128 at a time.
	for (let i = 0; i < 200; i++) slow.channel.send(new Uint8Array(64 * 1024));
	slow.channel.end();
	await flush();
	mock.timers.tick(100_000);
	holder("192.0.2.1").more("192.0.2.1");
	await flush();
	mock.timers.tick(100_000);
	assert.deepEqual(slow.guest.log, ["connect"]);
	mock.timers.tick(30_000);
	assert.equal((slow.guest.error as NetError | null)?.why, "no-half-close");
});

test("a backend that closes within connect() is a failure, and not a fault of the adapter", async () => {
	const log: string[] = [], way = fromBackend({ lookup: async () => [], connect: (_a, e) => { e.onClose(null); return { write() {}, end() {}, destroy() {}, pause() {}, resume() {}, buffered: 0 }; } });
	way.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1, { opened() {}, data() {}, sent() {}, ended() {}, closed: (e) => log.push(e?.code ?? "close") });
	await ticks();
	assert.deepEqual(log, ["close"]);
});

test("a lost socket: a reader gets its bytes first, a writer the error at once, and nothing stays", async () => {
	const lost = async (writes: boolean) => {
		Socket.all = [];
		const t = transport(1), { guest, channel } = connect(t, "192.0.2.1", 1500);
		await guest.until(() => guest.log.length === 1);
		void holder("192.0.2.1").stream("192.0.2.1", 5);
		await ticks(5);
		holder("192.0.2.1").lose();
		await ticks(5);
		assert.deepEqual([guest.bytes, guest.log], [1500, ["connect"]]);
		if (writes) channel.send(new Uint8Array(1));
		else channel.credit(1e6);
		await ticks(5);
		assert.equal((guest.error as NetError | null)?.code, "ECONNRESET");
		return guest.bytes;
	};
	assert.ok(await lost(false) >= 2000);
	assert.equal(await lost(true), 1500);
	mock.timers.enable({ apis: ["setTimeout"] });
	const { guest, channel } = connect(transport(1), "192.0.2.3", 1000);
	channel.reset();
	channel.end();
	mock.timers.tick(130_000);
	assert.deepEqual(guest.log, []);
});

for (const action of ["timer", "wake", "credit"] as const) test("a single Wisp reader with waiting bytes expires on " + action, async () => {
	const t = transport(1), host = "192.0.2.1", { guest, channel } = connect(t, host, 100);
	await guest.until(() => guest.log.length === 1);
	await ticks();
	mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	await holder(host).stream(host, 1);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(guest.bytes, 100);
	mock.timers.tick(299_999);
	channel.credit(50);
	mock.timers.tick(299_999);
	assert.equal(guest.bytes, 150);
	assert.deepEqual(guest.log, ["connect"]);
	if (action === "timer") mock.timers.tick(1);
	else {
		mock.timers.setTime(Date.now() + 86_400_000);
		if (action === "wake") t.wake!();
		else channel.credit(500);
	}
	assert.deepEqual(guest.log, ["connect", "error"]);
	assert.equal((guest.error as NetError).why, "slow-reader");
	assert.equal(guest.bytes, 150);
	mock.timers.tick(600_000);
	assert.deepEqual(guest.log, ["connect", "error"]);
});

test("a Wisp close with no reply has a deadline even without receive credit", async () => {
	const { guest, channel } = connect(transport(1), "192.0.2.1", 0);
	await guest.until(() => guest.log.length === 1);
	mock.timers.enable({ apis: ["setTimeout"] });
	channel.end();
	mock.timers.tick(120_000);
	assert.equal((guest.error as NetError | null)?.why, "no-half-close");
});

test("closing Wisp releases unread bytes and disables late credit", async () => {
	const t = transport(1), host = "192.0.2.1", { guest, channel } = connect(t, host, 100);
	await guest.until(() => guest.log.length === 1);
	await ticks();
	mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	await holder(host).stream(host, 1);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(guest.bytes, 100);
	t.close();
	channel.credit(900);
	mock.timers.tick(600_000);
	assert.equal(guest.bytes, 100);
	assert.equal((guest.error as NetError | null)?.why, "closed");
	assert.deepEqual(guest.log, ["connect", "error"]);
});

test("an empty Wisp packet needs no credit and starts no read deadline", async () => {
	const host = "192.0.2.1", { guest, channel } = connect(transport(1), host, 0);
	await guest.until(() => guest.log.length === 1);
	await ticks();
	mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
	await holder(host).stream(host, 1, 0);
	await new Promise<void>(resolve => setImmediate(resolve));
	mock.timers.tick(300_000);
	assert.deepEqual(guest.log, ["connect"]);
	channel.credit(1000);
	await holder(host).stream(host, 1);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(guest.bytes, 1000);
	mock.timers.tick(300_000);
	assert.deepEqual(guest.log, ["connect"]);
});

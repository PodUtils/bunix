// SPDX-License-Identifier: 0BSD
// The forward road, with a relay in memory behind a WebSocketStream double.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { forward } from "../src/forward.ts";
import { opening } from "../src/gate.ts";
import { guestNet } from "../src/guest.ts";
import { relayTokens } from "../src/tokens.ts";
import type { NetError, Transport } from "../src/transport.ts";
import { Guest, ticks } from "./memory.ts";

/** One socket at the relay. */
class Socket {
	static all: Socket[] = [];
	/** Hosts that are away, targets that no relay reaches, and the one good token. */
	static away = new Set<string>();
	static dead = new Set<string>();
	static good = "t1";
	static pending = 0;
	/** Relays that never answer a new socket. */
	static frozen = false;
	/** Targets for which a relay never answers, and the time that an opening takes. */
	static silent = new Set<string>();
	static takesMs = 2;
	static tries = 0;
	static most = 0;
	readonly url: URL;
	opened: Promise<{ readable: ReadableStream; writable: WritableStream }>;
	closed: Promise<{ closeCode: number; reason: string }>;
	got = "";
	taken = 0;
	left: number | null = null;
	/** The relay takes no more bytes of the page until go(). */
	stuck = false;
	#go: (() => void) | null = null;
	#out!: ReadableStreamDefaultController<ArrayBuffer>;
	#pull: (() => void) | null = null;
	#over!: (info: { closeCode: number; reason: string }) => void;

	constructor(url: string, options?: { signal?: AbortSignal }) {
		this.url = new URL(url);
		Socket.tries++;
		this.closed = new Promise((r) => { this.#over = r; });
		Socket.most = Math.max(Socket.most, ++Socket.pending);
		if (Socket.frozen || Socket.silent.has(this.url.pathname.split("/")[2]!)) {
			this.opened = new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("AbortError"))));
			this.opened.catch(() => {});
			return;
		}
		const lazy = this.url.searchParams.get("dial") === "lazy";
		const target = this.url.pathname.split("/")[2]!;
		this.opened = ticks(Socket.takesMs).then(() => {
			Socket.pending--;
			if (Socket.away.has(this.url.host) || this.url.searchParams.get("token") !== Socket.good || (!lazy && Socket.dead.has(target))) throw new Error("WebSocketError");
			if (!lazy) Socket.all.push(this);
			const readable = new ReadableStream<ArrayBuffer>({
				start: (c) => { this.#out = c; },
				pull: () => { this.taken++; this.#pull?.(); },
			}, { highWaterMark: 0 });
			return { readable, writable: new WritableStream<Uint8Array>({ write: async (m) => {
				if (this.stuck) await new Promise<void>((r) => { this.#go = r; });
				this.got += Buffer.from(m).toString();
			} }) };
		});
		this.opened.catch(() => {});
	}
	go(): void {
		this.stuck = false;
		this.#go?.();
	}
	/** Send `count` frames of 1000 bytes, each once the page reads. */
	async stream(count: number): Promise<void> {
		for (let i = 0; i < count; i++) {
			while (this.#out.desiredSize! <= 0 && !this.taken) await new Promise<void>((r) => { this.#pull = r; });
			this.taken = 0;
			this.#out.enqueue(new Uint8Array(1000).fill(i).buffer);
		}
	}
	/** The relay's Close. */
	end(closeCode: number, reason: string): void {
		this.#out.close();
		this.#over({ closeCode, reason });
	}
	close(info?: { closeCode?: number }): void {
		this.left = info?.closeCode ?? 1005;
		try { this.#out.close(); } catch { /* It is closed. */ }
		this.#over({ closeCode: this.left, reason: "" });
	}
}
Object.assign(globalThis, { WebSocketStream: Socket });

let open: Transport | null = null;
function net(hosts = ["a", "b"], more: Partial<Parameters<typeof forward>[0]> = {}) {
	const lines: string[] = [];
	open = forward({ hosts: () => hosts, token: async () => Socket.good, resolve: async () => ({ addresses: [], ttl: 1 }), ...more });
	const backend = guestNet(open, { eagerPorts: [], log: (l) => lines.push(l) });
	return { backend, lines, connect(host: string) {
		const guest = new Guest();
		return { guest, conn: backend.connect({ host, port: 22 }, guest) };
	} };
}
afterEach(() => {
	open?.close();
	Socket.all = [];
	Socket.away.clear();
	Socket.dead.clear();
	Socket.good = "t1";
	Socket.frozen = false;
	Socket.silent.clear();
	Socket.takesMs = 2;
	Socket.pending = 0;
	Socket.most = Socket.tries = 0;
	mock.timers.reset();
});

test("bytes both ways, and the end of the target", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	conn.write(Buffer.from("early "));
	await guest.until(() => guest.log.length === 1);
	conn.write(Buffer.from("late"));
	const relay = Socket.all[0]!;
	assert.equal(relay.url.pathname, "/connect/192.0.2.1/22");
	await relay.stream(5);
	relay.end(1000, "target closed");
	await guest.until(() => guest.log.includes("close"));
	assert.deepEqual([guest.bytes, relay.got, guest.log], [5000, "early late", ["connect", "end", "close"]]);
	assert.equal(conn.buffered, 0);
});

test("a guest that stops to read stops the relay, and the end waits for the bytes", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	conn.pause();
	let sent = false;
	const relay = Socket.all[0]!;
	void relay.stream(2000).then(() => {
		sent = true;
		relay.end(1000, "target closed");
	});
	await ticks(50);
	assert.equal(sent, false);
	assert.equal(guest.bytes, 0);
	conn.resume();
	await guest.until(() => guest.log.includes("close"));
	assert.equal(guest.bytes, 2_000_000);
	assert.ok(guest.parts.every((p, i, all) => i === 0 || (p[0]! - all[i - 1]!.at(-1)! + 256) % 256 <= 1), "in order");
});

test("a limit of the relay is a reset with its words", async () => {
	const { guest } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	Socket.all[0]!.end(1001, "session time cap");
	await guest.until(() => guest.error !== null);
	assert.equal((guest.error as NetError).code, "ECONNRESET");
	assert.match(guest.error!.message, /1001 session time cap/);
	assert.equal((guest.error as NetError).why, "relay-limit");
});

test("an idle connection ends as a server ends it", async () => {
	const { guest } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	Socket.all[0]!.end(1001, "idle timeout");
	await guest.until(() => guest.log.includes("close"));
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
});

test("a server that commits a request and loses its answer gets the request once", async () => {
	const { connect } = net();
	for (const words of ["write failed: Network connection lost.", "Network connection lost.", "client send failed: x"]) {
		Socket.all = [];
		const { guest, conn } = connect("192.0.2.1");
		await guest.until(() => guest.log.length === 1);
		conn.write(Buffer.from("pay"));
		await ticks();
		const requests = () => Socket.all.filter((s) => s.got === "pay").length;
		assert.equal(requests(), 1);
		Socket.all[0]!.end(1011, words);
		await guest.until(() => guest.error !== null);
		await ticks(50);
		assert.deepEqual([requests(), Socket.all.length, (guest.error as NetError).code], [1, 1, "ECONNRESET"], words);
	}
});

test("after such a loss the next connection to the target takes another relay", async () => {
	const { connect } = net(), one = connect("192.0.2.1");
	await one.guest.until(() => one.guest.log.length === 1);
	one.conn.write(Buffer.from("x"));
	await ticks();
	Socket.all[0]!.end(1011, "write failed: Network connection lost.");
	await one.guest.until(() => one.guest.error !== null);
	const two = connect("192.0.2.1"), other = connect("192.0.2.2");
	await two.guest.until(() => two.guest.log.length === 1);
	await other.guest.until(() => other.guest.log.length === 1);
	assert.deepEqual(Socket.all.map((s) => s.url.host), ["a", "b", "a"]);
});

test("a target that got no byte is asked again through another relay", async () => {
	// The dial failed, or the guest waits for the first word of the server (ssh).
	for (const words of ["connect failed: no answer within 10s", "target closed before sending anything", "Network connection lost."]) {
		Socket.all = [];
		const { guest, conn } = net().connect("192.0.2.1");
		await guest.until(() => guest.log.length === 1);
		Socket.all[0]!.end(1011, words);
		await ticks(20);
		conn.write(Buffer.from("hello"));
		await ticks();
		assert.deepEqual(Socket.all.map((s) => [s.url.host, s.got]), [["a", ""], ["b", "hello"]], words);
		await Socket.all[1]!.stream(3);
		Socket.all[1]!.end(1000, "target closed");
		await guest.until(() => guest.log.includes("close"));
		assert.deepEqual([guest.bytes, guest.log, conn.buffered], [3000, ["connect", "end", "close"], 0]);
	}
});

test("a dial that failed after the guest wrote: the relay kept the bytes, and the guest hears of it", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	conn.write(Buffer.from("x"));
	await ticks();
	Socket.all[0]!.end(1011, "connect failed: no answer within 10s");
	await guest.until(() => guest.error !== null);
	assert.equal(Socket.all.length, 1);
});

test("a target that no host reaches is refused; a host that is away is not used", async () => {
	Socket.dead.add("192.0.2.9");
	Socket.away.add("a");
	const { connect } = net(), bad = connect("192.0.2.9"), good = connect("192.0.2.1");
	await good.guest.until(() => good.guest.log.length === 1);
	await bad.guest.until(() => bad.guest.error !== null);
	assert.equal((bad.guest.error as NetError).code, "ECONNREFUSED");
	assert.equal(Socket.all[0]!.url.host, "b");
});

test("connections wait while no relay answers, and a new token opens them", async () => {
	const file = { hosts: ["a.example"], token: "old", expires: Date.now() + 3.6e6 };
	const tokens = relayTokens(file, { mint: async () => ({ token: "t2", expires: Date.now() + 7.2e6 }) });
	Socket.good = "t2";
	const { connect, lines } = net(["a"], { token: tokens.token, hosts: tokens.hosts }), { guest } = connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	assert.equal(Socket.all[0]!.url.searchParams.get("token"), "t2");
	assert.equal(lines.length, 2);
});

test("a network that was away for a while does not lose the token", async () => {
	const tokens = relayTokens({ hosts: ["a.example", "b.example"], token: "t1", expires: Date.now() + 3.6e6 });
	Socket.away = new Set(["a.example", "b.example"]);
	const { connect } = net(["a", "b"], { token: tokens.token, hosts: tokens.hosts }), { guest } = connect("192.0.2.1");
	await ticks(400);
	assert.deepEqual(guest.log, []);
	Socket.away.clear();
	await guest.until(() => guest.log.length === 1);
	assert.ok(tokens.expires > Date.now());
});

test("with no relay host, no socket opens and no token leaves the page", async () => {
	const { connect } = net([]), { guest } = connect("192.0.2.1");
	await ticks(400);
	assert.deepEqual([Socket.tries, guest.log], [0, []]);
	const tokens = relayTokens({ hosts: ["", "connect", "relay.example", "a/b.example", "a@b.example"], token: "t1", expires: Date.now() + 3.6e6 });
	assert.deepEqual(tokens.hosts(443), ["relay.example"]);
});

test("a burst opens at most 10 sockets at the same time", async () => {
	const { connect } = net(), all = Array.from({ length: 50 }, (_, i) => connect(`192.0.2.${i}`));
	for (const { guest } of all) await guest.until(() => guest.log.length === 1);
	assert.equal(Socket.most, 10);
});

test("the end of the guest closes the socket once the target is silent", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	mock.timers.enable({ apis: ["setTimeout"] });
	conn.end();
	mock.timers.tick(14_000);
	assert.equal(Socket.all[0]!.left, null);
	mock.timers.tick(1000);
	assert.equal(Socket.all[0]!.left, 1000);
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
});

test("an upload on a slow line is not cut after the end of the guest", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	mock.timers.enable({ apis: ["setTimeout"] });
	const relay = Socket.all[0]!;
	relay.stuck = true;
	for (let i = 0; i < 3; i++) conn.write(new Uint8Array(1000));
	conn.end();
	mock.timers.tick(60_000);
	assert.deepEqual([relay.left, guest.log], [null, ["connect"]]);
	relay.go();
	for (let i = 0; i < 50; i++) await Promise.resolve();
	mock.timers.tick(15_000);
	assert.deepEqual([relay.got.length, relay.left, guest.log], [3000, 1000, ["connect", "end", "close"]]);
});

test("an idle end with bytes of the guest on their way is a loss", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	const relay = Socket.all[0]!;
	relay.stuck = true;
	conn.write(new Uint8Array(1000));
	await ticks();
	relay.end(1001, "idle timeout");
	await guest.until(() => guest.log.length === 2 || guest.error !== null);
	assert.equal((guest.error as NetError | null)?.code, "ECONNRESET");
});

test("the first bytes go out before those that the opening brings", async () => {
	net();
	const channel = open!.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1000, { opened: () => channel.send(Buffer.from("B")), data() {}, sent() {}, ended() {}, closed() {} });
	channel.send(Buffer.from("A"));
	await ticks(20);
	assert.equal(Socket.all[0]!.got, "AB");
});

for (const [name, more] of [["relays that take the socket and say nothing", {}], ["a token that never comes", { token: () => new Promise<string>(() => {}) }]] as const) {
	test(`${name}: the guest hears of it in time`, async () => {
		mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
		Socket.frozen = true;
		const { guest } = net(["a", "b", "c"], more).connect("192.0.2.1");
		for (let i = 0; i < 25; i++) {
			mock.timers.tick(1000);
			for (let k = 0; k < 30; k++) await Promise.resolve();
		}
		assert.equal((guest.error as NetError | null)?.code, "EHOSTUNREACH");
		const tries = Socket.tries;
		for (let i = 0; i < 60; i++) {
			mock.timers.tick(1000);
			for (let k = 0; k < 30; k++) await Promise.resolve();
		}
		assert.equal(Socket.tries, tries, "no socket for a guest that is gone");
	});
}

test("a token that every relay refuses is replaced, also when the site still gives it", async () => {
	let minted = 0;
	const file = { hosts: ["a.example"], token: "old", expires: Date.now() + 90 * 86_400_000 };
	const tokens = relayTokens("relay.json", {
		fetch: async () => Response.json(file), mint: async () => ({ token: `new${++minted}`, expires: Date.now() + 3 * 86_400_000 }),
	});
	assert.equal(await tokens.token(null), "old");
	mock.timers.enable({ apis: ["Date"], now: Date.now() + 120_000 });
	await tokens.token("old");
	for (let i = 0; i < 50; i++) await Promise.resolve();
	assert.deepEqual([minted, await tokens.token(null)], [1, "new1"]);
});

test("a target that closes with bytes of the guest on their way: its last words, then a loss", async () => {
	for (const [code, words] of [[1000, "target closed"], [1011, "target closed before sending anything"]] as const) {
		Socket.all = [];
		const { guest, conn } = net().connect("192.0.2.1");
		await guest.until(() => guest.log.length === 1);
		const relay = Socket.all[0]!;
		relay.stuck = true;
		conn.write(new Uint8Array(1000));
		await ticks();
		if (code === 1000) await relay.stream(2);
		relay.end(code, words);
		await guest.until(() => guest.log.includes("close") || guest.error !== null);
		assert.deepEqual([guest.bytes, (guest.error as NetError | null)?.code], [code === 1000 ? 2000 : 0, "ECONNRESET"], words);
	}
});

test("after the end of the guest, an answer that waits for its reader is not cut", async () => {
	const got: number[] = [], log: string[] = [];
	net();
	const channel = open!.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1000, {
		opened: () => log.push("open"), data: (b) => got.push(b.length), sent() {}, ended: () => log.push("end"), closed: (e) => log.push(e ? "error" : "close"),
	});
	await ticks(20);
	const relay = Socket.all[0]!;
	void relay.stream(2).then(() => relay.end(1000, "target closed"));
	await ticks(5);
	mock.timers.enable({ apis: ["setTimeout"] });
	channel.end();
	mock.timers.tick(20_000);
	assert.deepEqual([relay.left, log], [null, ["open"]]);
	mock.timers.reset();
	channel.credit(5000);
	await ticks(5);
	assert.deepEqual([got, log], [[1000, 1000], ["open", "end", "close"]]);
});

test("one connection that hangs ends in time, also while others open", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const { connect } = net(["a", "b", "c"]), step = async () => { mock.timers.tick(1000); for (let k = 0; k < 40; k++) await Promise.resolve(); };
	Socket.silent.add("192.0.2.9");
	const { guest } = connect("192.0.2.9");
	for (let i = 0; i < 60; i++) {
		if (i % 5 === 0) connect(`192.0.2.${100 + i}`);
		await step();
	}
	assert.deepEqual([(guest.error as NetError | null)?.code, guest.log.length], ["ETIMEDOUT", 1]);
});

test("a long queue of openings does not fail while the relay answers", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	Socket.takesMs = 1000;
	const { connect } = net(["a"]), all = Array.from({ length: 300 }, (_, i) => connect(`192.0.2.${i}`));
	for (let i = 0; i < 40; i++) {
		mock.timers.tick(1000);
		for (let k = 0; k < 60; k++) await Promise.resolve();
	}
	assert.equal(all.filter(({ guest }) => guest.log[0] === "connect").length, 300);
});

test("a token that does not come keeps no place of the page", async () => {
	let hang = true, calls = 0;
	// The hosts are known, and then the site is silent.
	const { connect } = net(["a"], { token: () => (hang && ++calls > 12 ? new Promise<string>(() => {}) : Promise.resolve("t1")) });
	for (let i = 0; i < 12; i++) connect(`192.0.2.${i}`);
	await ticks(5);
	hang = false;
	const { guest } = connect("192.0.2.77");
	await guest.until(() => guest.log.length === 1, 300);
});

test("a closed transport opens nothing", async () => {
	const { guest } = net().connect("192.0.2.1");
	open!.close();
	const late = new Guest();
	guestNet(open!, { eagerPorts: [] }).connect({ host: "192.0.2.2", port: 22 }, late);
	await ticks(20);
	assert.deepEqual([Socket.tries, guest.log, late.log], [0, ["error"], ["error"]]);
});

test("the doubt stays with the token that was refused", async () => {
	const day = 86_400_000, file = { hosts: ["a.example"], token: "A", expires: Date.now() + 9 * day };
	const tokens = relayTokens("relay.json", { fetch: async () => Response.json(file) });
	assert.equal(await tokens.token(null), "A");
	tokens.give("B", Date.now() + day);
	await tokens.token("A");
	for (let i = 0; i < 50; i++) await Promise.resolve();
	assert.equal(await tokens.token(null), "B");
	// The answer to a refusal of the only token does not wait for a minute.
	let minted = 0;
	const one = relayTokens("relay.json", { fetch: async () => Response.json(file), mint: async () => ({ token: `new${++minted}`, expires: Date.now() + day }) });
	assert.equal(await one.token(null), "A");
	await one.token("A");
	for (let i = 0; i < 50; i++) await Promise.resolve();
	assert.equal(await one.token(null), "new1");
});

test("an answer of the site that comes too late changes nothing", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
	const file = (host: string) => Response.json({ hosts: [host], token: `of-${host}`, expires: Date.now() + 9e8 });
	let first!: (r: Response) => void, n = 0;
	const tokens = relayTokens("relay.json", { fetch: () => (n++ ? Promise.resolve(file("new.example")) : new Promise((r) => { first = r; })) });
	void tokens.token(null).catch(() => {});
	await flush();
	mock.timers.tick(61_000);
	await flush();
	await tokens.token(null);
	first(file("old.example"));
	await flush();
	assert.deepEqual([...tokens.hosts(443)], ["new.example"]);
});

test("a place that gets free goes to the one that waits", async () => {
	let most = 0, now = 0;
	const ends: (() => void)[] = [];
	const start = () => opening(() => { most = Math.max(most, ++now); return new Promise<void>((r) => ends.push(() => { now--; r(); })); });
	const all = Array.from({ length: 11 }, start);
	await ticks();
	ends[0]!();
	for (let i = 0; i < 6; i++) {
		all.push(start());
		await Promise.resolve();
	}
	for (let i = 0; i < 20; i++) {
		await ticks();
		for (const end of ends.splice(0)) end();
	}
	await Promise.all(all);
	assert.equal(most, 10);
});

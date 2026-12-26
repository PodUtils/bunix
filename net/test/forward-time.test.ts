// SPDX-License-Identifier: 0BSD
// The forward road, with a relay in memory: tokens, and the time of an opening.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { forward } from "../src/forward.ts";
import { opening } from "../src/gate.ts";
import { guestNet } from "../src/guest.ts";
import { relayTokens } from "../src/tokens.ts";
import type { NetError, Transport } from "../src/transport.ts";
import { Guest, ticks } from "./memory.ts";
import { reset, Socket } from "./relay-double.ts";

let open: Transport | null = null;
function net(hosts = ["a", "b"], more: Partial<Parameters<typeof forward>[0]> = {}) {
	const lines: string[] = [];
	open = forward({ hosts: () => hosts, token: async () => Socket.good, resolve: async () => ({ addresses: [], ttl: 1 }), ...more });
	const backend = guestNet(open, { eagerPorts: [], log: (l) => lines.push(l) });
	return { backend, lines, connect(host: string) {
		const guest = new Guest(), conn = (guest.closes = backend.connect({ host, port: 22 }, guest));
		return { guest, conn };
	} };
}
afterEach(() => {
	open?.close();
	mock.timers.reset();
	reset();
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

test("the time in the queue of the page does not count, also for the second relay", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const { connect } = net(["a", "b"]), run = async (s: number) => { for (let i = 0; i < s; i++) { mock.timers.tick(1000); for (let k = 0; k < 60; k++) await Promise.resolve(); } };
	Socket.takesMs = 1000;
	Socket.deadAt.add("a/192.0.2.9");
	const { guest } = connect("192.0.2.9");
	await run(1);
	for (let i = 0; i < 300; i++) connect(`198.51.100.${i}`);
	await run(45);
	assert.deepEqual(guest.log, ["connect"]);
});

test("a site that is silent for one connection does not hold it while others open", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	let hang = true;
	const { connect } = net(["a"], { token: () => (hang ? new Promise<string>(() => {}) : Promise.resolve("t1")) }), { guest } = connect("192.0.2.9");
	await Promise.resolve();
	hang = false;
	for (let i = 0; i < 30; i++) {
		if (i % 5 === 0) connect(`192.0.2.${100 + i}`);
		mock.timers.tick(1000);
		for (let k = 0; k < 40; k++) await Promise.resolve();
	}
	assert.equal((guest.error as NetError | null)?.code, "EHOSTUNREACH");
});

test("while the relays are away, the site is asked at most twice in a minute", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	let asked = 0;
	const tokens = relayTokens("relay.json", { fetch: async () => Response.json({ hosts: ["a.example"], token: `t${++asked}`, expires: Date.now() + 9e8 + asked }) });
	for (let i = 0; i < 55; i++) {
		await tokens.token(await tokens.token(null));
		mock.timers.tick(1000);
		for (let k = 0; k < 20; k++) await Promise.resolve();
	}
	assert.ok(asked <= 2, `asked ${asked} times`);
});

test("a file with the hosts that came too late is read again, and a mint that throws harms nothing", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
	let n = 0, bad = false;
	const tokens = relayTokens("relay.json", {
		fetch: () => (n++ ? Promise.resolve(Response.json({ hosts: ["a.example"], token: "t", expires: Date.now() + 9e8 })) : new Promise(() => {})),
		mint: () => { if (bad) throw new Error("no"); return Promise.resolve({ token: "minted", expires: Date.now() + 9e8 }); },
	});
	const first = tokens.token(null);
	await flush();
	mock.timers.tick(10_000);
	assert.equal(await first, "minted");
	mock.timers.tick(61_000);
	await tokens.token(null);
	await flush();
	assert.deepEqual([...tokens.hosts(443)], ["a.example"]);
	bad = true;
	mock.timers.tick(61_000);
	await tokens.token("minted");
	await flush();
	assert.equal(await tokens.token(null), "t");
});

test("a connection that nobody used for long and that the relay lost opens again, with its whole time", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const { connect } = net(["a", "b"]), { guest } = connect("192.0.2.1"), run = async (s: number) => { for (let i = 0; i < s; i++) { mock.timers.tick(1000); for (let k = 0; k < 40; k++) await Promise.resolve(); } };
	await run(170);
	Socket.takesMs = 5000;
	Socket.all[0]!.end(1011, "Network connection lost.");
	await run(6);
	assert.deepEqual([Socket.all.map((s) => s.url.host), guest.log], [["a", "b"], ["connect"]]);
});

test("a guest that ended early does not lose the second opening to its old timer", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const { connect } = net(["a", "b"]), { guest, conn } = connect("192.0.2.1"), run = async (s: number) => { for (let i = 0; i < s; i++) { mock.timers.tick(1000); for (let k = 0; k < 40; k++) await Promise.resolve(); } };
	await run(1);
	conn.end();
	await run(13);
	Socket.takesMs = 5000;
	Socket.all[0]!.end(1011, "Network connection lost.");
	await run(6);
	assert.deepEqual([Socket.all.length, guest.log], [2, ["connect"]]);
});

test("replacing the relay releases the opening slots before a browser timer runs", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
	Socket.frozen = true;
	const old = net(["old.example"]);
	const clients = Array.from({ length: 100 }, () => old.connect("192.0.2.1").guest);
	await flush();
	assert.equal(Socket.pending, 10);
	old.backend.close();
	await flush();
	assert.equal(Socket.pending, 0, "the old handshakes have stopped");
	assert.ok(clients.every(g => g.log.join() === "error" && (g.error as NetError)?.code === "ECONNRESET"));
	Socket.frozen = false;
	const next = net(["new.example"]).connect("192.0.2.2").guest;
	await flush();
	assert.equal(Socket.tries, 11, "only the fresh handshake was added");
	mock.timers.tick(Socket.takesMs);
	await flush();
	assert.deepEqual(next.log, ["connect"]);
});

test("retiring the relay stops its pending shared probe", async () => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
	Socket.dead.add("192.0.2.1");
	Socket.silent.add("example.com");
	const old = net(["old.example"]);
	old.connect("192.0.2.1");
	await flush();
	mock.timers.tick(Socket.takesMs);
	await flush();
	assert.deepEqual([Socket.tries, Socket.pending], [2, 1]);
	old.backend.close();
	await flush();
	assert.equal(Socket.pending, 0);
});

test("closing before the first opening leaves the site alone", async () => {
	let reads = 0;
	const old = net(["old.example"], { token: async () => { reads++; return Socket.good; } });
	old.connect("192.0.2.1");
	old.backend.close();
	await ticks(0);
	assert.equal(reads, 0);
});

test("a cancelled opening leaves the queue while the ten active slots stay in use", async () => {
	const release = Promise.withResolvers<void>();
	const active = Array.from({ length: 10 }, () => opening(() => release.promise));
	const controller = new AbortController();
	let starts = 0;
	const dial = async () => { starts++; };
	const cancelled = opening(dial, controller.signal);
	const next = opening(dial);
	try {
		controller.abort();
		await assert.rejects(cancelled, { name: "AbortError" });
		assert.equal(starts, 0);
	} finally {
		release.resolve();
		await Promise.all(active);
		await next;
	}
	assert.equal(starts, 1);
});

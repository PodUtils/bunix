// SPDX-License-Identifier: 0BSD
// The forward road, with a relay in memory: bytes, ends and the choice of a relay.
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
	assert.notEqual(Socket.all[0]!.left, null);
	assert.deepEqual([guest.log, (guest.error as NetError | null)?.why], [["connect", "error"], "no-half-close"]);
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
	assert.deepEqual([relay.got.length, relay.left, guest.log], [3000, 1005, ["connect", "error"]]);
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
		// With an "end" before the error, `nc` would go away with success.
		assert.deepEqual([guest.bytes, guest.log, (guest.error as NetError | null)?.code], [code === 1000 ? 2000 : 0, ["connect", "error"], "ECONNRESET"], words);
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

test("a closed transport opens nothing", async () => {
	const { guest } = net().connect("192.0.2.1");
	open!.close();
	const late = new Guest();
	guestNet(open!, { eagerPorts: [] }).connect({ host: "192.0.2.2", port: 22 }, late);
	await ticks(20);
	assert.deepEqual([Socket.tries, guest.log, late.log], [0, ["error"], ["error"]]);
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

test("a link that is lost while the guest does not read is an error, and no good end", async () => {
	const log: string[] = [];
	net();
	const channel = open!.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1000, {
		opened: () => log.push("open"), data: () => log.push("data"), sent() {}, ended: () => log.push("end"), closed: (e) => log.push(e?.code ?? "close"),
	});
	await ticks(20);
	void Socket.all[0]!.stream(1);
	await ticks(5);
	channel.end();
	Socket.all[0]!.lose();
	await ticks(5);
	assert.deepEqual(log, ["open", "data", "ECONNRESET"]);
});

const flush = async () => { for (let k = 0; k < 40; k++) await Promise.resolve(); };

test("an answer that pauses after the end of the guest is not cut, and a longer silence is no good end", async () => {
	for (const goesOn of [true, false]) {
		Socket.all = [];
		const { guest, conn } = net().connect("192.0.2.1");
		await guest.until(() => guest.log.length === 1);
		mock.timers.enable({ apis: ["setTimeout"] });
		conn.end();
		const relay = Socket.all[0]!;
		void relay.stream(1);
		await flush();
		assert.equal(guest.bytes, 1000);
		mock.timers.tick(goesOn ? 60_000 : 120_000);
		if (goesOn) {
			void relay.stream(1);
			await flush();
			relay.end(1000, "target closed");
			await flush();
			assert.deepEqual([guest.bytes, guest.log], [2000, ["connect", "end", "close"]]);
		} else assert.deepEqual([guest.log, (guest.error as NetError | null)?.why], [["connect", "error"], "no-half-close"]);
		mock.timers.reset();
	}
});

test("a relay that ends the connection while the guest does not read is heard", async () => {
	const log: string[] = [];
	net();
	const channel = open!.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1000, {
		opened: () => log.push("open"), data: () => log.push("data"), sent() {}, ended: () => log.push("end"), closed: (e) => log.push(e?.why ?? "close"),
	});
	await ticks(20);
	void Socket.all[0]!.stream(1);
	await ticks(5);
	Socket.all[0]!.end(1001, "session time cap");
	await ticks(5);
	assert.deepEqual(log, ["open", "data", "relay-limit"]);
	channel.reset();
});

/** A channel with no guest, so that a test gives each credit itself. */
async function raw(credit: number) {
	const log: string[] = [], got: number[] = [];
	net();
	const channel = open!.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, credit, {
		opened: () => log.push("open"), data: (b) => got.push(b.length), sent() {}, ended: () => log.push("end"), closed: (e) => log.push(e?.why ?? "close"),
	});
	await ticks(20);
	return { log, got, channel, relay: Socket.all[0]! };
}

test("an answer that began before the end of the guest has 2 minutes for its next part, a greeting before the upload has not", async () => {
	for (const greeting of [false, true]) {
		Socket.all = [];
		const { log, channel, relay } = await raw(1e6);
		mock.timers.enable({ apis: ["setTimeout"] });
		if (!greeting) channel.send(new Uint8Array(10));
		void relay.stream(1);
		await flush();
		if (greeting) channel.send(new Uint8Array(10));
		await flush();
		channel.end();
		mock.timers.tick(16_000);
		assert.deepEqual(log, greeting ? ["open", "no-half-close"] : ["open"]);
		mock.timers.tick(105_000);
		assert.equal(log.at(-1), "no-half-close");
		mock.timers.reset();
	}
});

test("the end comes also when the last credit takes exactly the last byte", async () => {
	for (const [code, words, want] of [[1011, "Network connection lost.", ["open", "relay-lost"]], [1000, "target closed", ["open", "end", "close"]]] as const) {
		Socket.all = [];
		const { log, got, channel, relay } = await raw(600);
		channel.end();
		void relay.stream(1);
		await ticks(5);
		relay.end(code, words);
		await ticks(5);
		assert.deepEqual([log, got], [["open"], [600]], words);
		channel.credit(400);
		await ticks(5);
		assert.deepEqual([log, got], [want, [600, 400]], words);
	}
});

test("an end is seen with no credit left, after the bytes in front of it, and a bad one at once by a guest that writes", async () => {
	for (const [credit, code, words, first, then] of [
		[1000, 1011, "Network connection lost.", ["open", "relay-lost"], ["open", "relay-lost"]],
		[600, 1011, "Network connection lost.", ["open"], ["open", "relay-lost"]],
		[1000, 1000, "target closed", ["open", "end", "close"], ["open", "end", "close"]],
		[600, 1000, "target closed", ["open"], ["open", "end", "close"]],
	] as const) {
		Socket.all = [];
		const { log, got, channel, relay } = await raw(credit);
		void relay.stream(1);
		await ticks(5);
		relay.end(code, words);
		await ticks(5);
		assert.deepEqual(log, first, `${credit} ${words}`);
		channel.credit(5000);
		await ticks(5);
		assert.deepEqual([log, got.reduce((a, b) => a + b)], [then, 1000], `${credit} ${words}`);
	}
	Socket.all = [];
	const { log, channel, relay } = await raw(600);
	void relay.stream(1);
	await ticks(5);
	relay.end(1011, "Network connection lost.");
	await ticks(5);
	channel.send(new Uint8Array(1));
	assert.deepEqual(log, ["open", "relay-lost"]);
});

test("a guest that ends its upload while it takes the last answer does not wait 2 minutes", async () => {
	const log: string[] = [];
	net();
	const channel = open!.open({ proto: "tcp", host: "192.0.2.1", port: 22 }, 1e6, {
		opened: () => log.push("open"), sent() {}, ended: () => log.push("end"), closed: (e) => log.push(e?.why ?? "close"),
		data() {
			channel.send(new Uint8Array(10));
			channel.end();
		},
	});
	await ticks(20);
	mock.timers.enable({ apis: ["setTimeout"] });
	void Socket.all[0]!.stream(1);
	await flush();
	mock.timers.tick(15_000);
	assert.deepEqual(log, ["open", "no-half-close"]);
});

test("a lost link is heard with no credit left, also when only the socket says so", async () => {
	const { log, channel, relay } = await raw(1000);
	void relay.stream(1);
	await ticks(5);
	channel.end();
	relay.lose(true);
	await ticks(5);
	assert.deepEqual(log, ["open", "relay-lost"]);
});

test("with a relay that takes the end of one side: the target hears it, and its late answer is whole", async () => {
	Socket.endFrame = true;
	const { guest, conn } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	const relay = Socket.all[0]!;
	await ticks();
	mock.timers.enable({ apis: ["setTimeout"] });
	conn.write(Buffer.from("question"));
	conn.end();
	await flush();
	assert.deepEqual([relay.got, relay.texts], ["question", ['{"type":"end"}']]);
	mock.timers.tick(170_000);
	assert.deepEqual([relay.left, guest.log], [null, ["connect"]]);
	void relay.stream(2);
	await flush();
	relay.end(1000, "target closed");
	await flush();
	assert.deepEqual([guest.bytes, guest.log], [2000, ["connect", "end", "close"]]);
});

test("the end of one side goes out once, also when the guest ended before the relay said that it takes it", async () => {
	Socket.endFrame = true;
	const { guest, conn } = net().connect("192.0.2.1");
	conn.write(Buffer.from("x"));
	conn.end();
	await guest.until(() => guest.log.length === 1);
	await ticks(5);
	assert.deepEqual([Socket.all[0]!.got, Socket.all[0]!.texts], ["x", ['{"type":"end"}']]);
	// The target never closed: nobody knows whether it took all.
	Socket.all[0]!.end(1001, "idle timeout");
	await guest.until(() => guest.log.length > 1);
	assert.deepEqual(guest.log, ["connect", "error"]);
});

test("a relay that does not take the end of one side gets no text frame", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	await guest.until(() => guest.log.length === 1);
	assert.equal(Socket.all[0]!.url.searchParams.get("end"), "frame");
	mock.timers.enable({ apis: ["setTimeout"] });
	conn.end();
	mock.timers.tick(15_000);
	await flush();
	assert.deepEqual([Socket.all[0]!.texts, guest.log], [[], ["connect", "error"]]);
});

test("an early guest end reaches the next relay if the first never negotiated END", async () => {
	const { guest, conn } = net().connect("192.0.2.1");
	conn.end();
	await guest.until(() => guest.log.length === 1);
	await ticks(5);
	Socket.endFrame = true;
	Socket.all[0]!.end(1011, "Network connection lost.");
	await ticks(20);
	assert.deepEqual(Socket.all.map((s) => [s.url.host, s.texts]), [["a", []], ["b", ['{"type":"end"}']]]);
	Socket.all[1]!.end(1000, "target closed");
	await guest.until(() => guest.log.includes("close"));
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
});

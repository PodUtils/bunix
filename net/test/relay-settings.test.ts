// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { first, frame, next, routeWorker } from "./relay-settings-worker.ts";
import { Guest } from "./memory.ts";

test("a site relay list read ends only when Linux replaces its network card", { timeout: 5000 }, async t => {
	const requests: AbortSignal[] = [];
	const w = routeWorker(undefined, undefined, async (url, init) => {
		assert.equal(url, "https://site.invalid/relays.json");
		const signal = init!.signal!;
		requests.push(signal);
		return new Promise<Response>((_, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
	}, true);
	t.after(() => w.close());
	w.route(null, "https://site.invalid/relays.json");
	w.open();
	const reader = new Guest();
	w.card.connect({ host: "192.0.2.1", port: 22 }, reader);
	await t.waitFor(() => assert.equal(requests.length, 1));
	w.route(null);
	w.wake();
	assert.equal(requests[0]!.aborted, false);
	w.open();
	assert.equal(requests[0]!.aborted, true);
	await reader.until(() => reader.error !== null);
	const fresh = new Guest();
	w.card.connect({ host: "192.0.2.1", port: 22 }, fresh);
	await fresh.until(() => fresh.error !== null);
	assert.equal(w.connections.length, 0);
	assert.equal(requests.length, 1);
});

test("Linux keeps its relay and its open connections until its next start", { timeout: 10_000 }, async t => {
	const w = routeWorker();
	t.after(() => w.close());
	w.route(first);
	w.open();
	let guest = w.attach().guest;
	assert.equal(w.reports.at(-1)?.relay, "none");
	const readers = [new Guest(), new Guest()];
	const sockets = readers.map((reader, i) => w.card.connect({ host: "192.0.2.1", port: i ? 22 : 80 }, reader));
	await Promise.resolve();
	for (const request of w.pending) request.onConnect();
	for (const reader of readers) await reader.until(() => reader.log.includes("connect"));
	const expected: string[] = [];
	const send = (word: string) => {
		expected.push(word);
		guest.send(frame(word));
	};
	guest.resume();
	for (let i = 0; i < 20; i++) {
		send("before-edit-" + i);
		w.route(next + i);
		for (let j = 0; j < 128; j++) send("packet-" + i + "-" + j);
		// Let the worker receive batches while Linux continues to send.
		await setImmediate();
		if (i === 9) {
			await guest.pause();
			guest = w.attach().guest;
			guest.resume();
		}
	}
	await guest.pause();
	assert.deepEqual(w.received(first), expected);
	assert.ok(w.connections.every(c => c.server === first));
	for (const [i, socket] of sockets.entries()) {
		socket.write(Buffer.from("stream-" + i));
		assert.deepEqual(readers[i]!.log, ["connect"]);
		assert.ok(w.received(first).includes("stream-" + i));
	}
	w.open();
	assert.equal(w.reports.at(-1)?.relay, "none");
	const fresh = w.attach().guest;
	guest.send(frame("retired-port"));
	for (let i = 0; i < 20; i++) fresh.send(frame("fresh-" + i));
	await fresh.pause();
	assert.deepEqual(w.received(next + 19), Array.from({ length: 20 }, (_, i) => "fresh-" + i));
	t.diagnostic("20 edits, 2580 datagrams on the active relay, 2 streams kept, 20 fresh datagrams on the last saved relay.");
});

test("a new Linux start discards both queued batches from its retired port", { timeout: 10_000 }, async t => {
	const w = routeWorker();
	t.after(() => w.close());
	w.route(first);
	w.open();
	let guest = w.attach().guest;
	for (let i = 0; i < 20; i++) {
		const server = next + i;
		// The full batch is in the message port. The last frame still waits in GuestLink.
		for (let n = 0; n < 129; n++) guest.send(frame(`old-${i}-${n}`));
		w.route(server);
		w.open();
		guest = w.attach().guest;
		guest.send(frame("fresh-" + i));
		await guest.pause();
	}
	// Include late deliveries to every earlier relay in the final count.
	for (let i = 0; i < 20; i++) assert.deepEqual(w.received(next + i), ["fresh-" + i]);
	assert.deepEqual(w.received(first), []);
	t.diagnostic("20 restarts. No old frames delivered from 2,580 queued. All 20 fresh controls arrived.");
});

test("restart reports a reset to every open and pending guest socket", { timeout: 10_000 }, async t => {
	const w = routeWorker();
	t.after(() => w.close());
	w.route(first);
	w.open();
	const guests = Array.from({ length: 100 }, () => new Guest());
	for (const guest of guests) w.card.connect({ host: "192.0.2.1", port: 22 }, guest);
	await t.waitFor(() => assert.equal(w.pending.length, 100));
	for (const remote of w.pending.slice(0, 50)) remote.onConnect();
	w.route(next);
	for (const [i, guest] of guests.entries()) assert.deepEqual(guest.log, i < 50 ? ["connect"] : []);
	w.open();
	// Late replies from the retired backend must not revive a socket.
	for (const remote of w.pending.slice(50)) remote.onConnect();
	for (const remote of w.pending) remote.onData(Buffer.from("late"));
	await setImmediate();
	for (const [i, guest] of guests.entries()) {
		assert.equal(guest.bytes, 0);
		assert.deepEqual(guest.log, i < 50 ? ["connect", "error"] : ["error"]);
		assert.equal((guest.error as NodeJS.ErrnoException)?.code, "ECONNRESET");
	}
	assert.equal(w.reports.at(-1)?.open, 0);
	assert.ok(w.connections.every(c => c.server === first));
});

test("a saved relay cannot enable or disable the running Linux connection", { timeout: 10_000 }, async t => {
	const w = routeWorker();
	t.after(() => w.close());
	w.route(null);
	w.open();
	w.route(next);
	const refused = new Guest();
	w.card.connect({ host: "192.0.2.1", port: 22 }, refused);
	await refused.until(() => refused.error !== null);
	assert.equal(w.connections.length, 0);
	assert.equal(w.reports.at(-1)?.relay, "none");

	w.open();
	const reader = new Guest();
	const stream = w.card.connect({ host: "192.0.2.1", port: 22 }, reader);
	await t.waitFor(() => assert.equal(w.pending.length, 1));
	w.pending[0]!.onConnect();
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.open, 1));
	assert.equal(w.reports.at(-1)?.relay, "none");
	w.pending[0]!.onData(Buffer.from("reply"));
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.relay, "on"));
	w.route(null);
	stream.write(Buffer.from("still open"));
	assert.deepEqual(w.received(next), ["still open"]);
	w.open();
	assert.equal(w.reports.at(-1)?.relay, "none");
	const offline = new Guest();
	w.card.connect({ host: "192.0.2.1", port: 22 }, offline);
	await offline.until(() => offline.error !== null);
	assert.equal(w.connections.length, 1);
});

test("a failed active relay cannot select a saved relay before restart", { timeout: 10_000 }, async t => {
	const w = routeWorker();
	t.after(() => w.close());
	w.route(first);
	w.open();
	const connect = () => {
		const guest = new Guest();
		w.card.connect({ host: "192.0.2.1", port: 22 }, guest);
		return guest;
	};
	const session = connect();
	await t.waitFor(() => assert.equal(w.pending.length, 1));
	w.pending[0]!.onConnect();
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.open, 1));
	assert.equal(w.reports.at(-1)?.relay, "none");
	w.pending[0]!.onData(Buffer.from("reply"));
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.relay, "on"));
	const datagrams = w.attach().guest;
	datagrams.send(frame("no reply"));
	await datagrams.pause();
	w.route(next);
	w.pending[0]!.onClose(new Error("connection lost"));
	await session.until(() => session.error !== null);
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.relay, "none"));
	const retry = connect();
	await t.waitFor(() => assert.equal(w.pending.length, 2));
	w.pending[1]!.onClose(new Error("relay unavailable"));
	await retry.until(() => retry.error !== null);
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.relay, "down"));
	assert.deepEqual(w.connections.map(c => c.server), [first, first, first]);

	w.open();
	connect();
	await t.waitFor(() => assert.equal(w.pending.length, 3));
	assert.equal(w.connections.at(-1)?.server, next);
	w.pending[2]!.onConnect();
	w.pending[2]!.onData(Buffer.from("reply"));
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.relay, "on"));
});

test("each Linux start receives its initial relay report", t => {
	const w = routeWorker();
	t.after(() => w.close());
	w.route(first);
	w.open();
	w.route(next);
	w.open();
	assert.deepEqual(w.reports.map(r => r.relay), ["none", "none"]);
	w.wake();
	assert.equal(w.reports.length, 2);
});

test("wake reports the unconfirmed connection before another timer runs", { timeout: 10_000 }, async t => {
	const w = routeWorker();
	t.after(() => w.close());
	w.route(first);
	w.open();
	const guest = new Guest();
	w.card.connect({ host: "192.0.2.1", port: 80 }, guest);
	await t.waitFor(() => assert.equal(w.pending.length, 1));
	w.pending[0]!.onConnect();
	w.pending[0]!.onData(Buffer.from("reply"));
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.relay, "on"));
	w.wake();
	assert.equal(w.reports.at(-1)?.relay, "none");
	w.pending[0]!.onData(Buffer.from("another reply"));
	await t.waitFor(() => assert.equal(w.reports.at(-1)?.relay, "on"));
	assert.equal(w.connections.length, 1);
});

test("a new network cancels pending DNS while save and wake keep it", { timeout: 5000 }, async t => {
	const requests: AbortSignal[] = [];
	const w = routeWorker(undefined, undefined, async (url, init) => {
		const signal = init!.signal!;
		requests.push(signal);
		if (requests.length === 1) {
			await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
		}
		const reply = Buffer.from(new URL(String(url)).searchParams.get("dns")!, "base64url");
		reply.writeUInt16BE(0x8180, 2);
		reply.writeUInt16BE(1, 6);
		const address = Buffer.from("c00c000100010000003c0004c0000201", "hex");
		return new Response(Buffer.concat([reply, address]));
	});
	t.after(() => w.close());
	w.route(first);
	w.open();
	const old = w.card;
	const pending = old.lookup("old.example");
	const ended = assert.rejects(pending, { code: "ECONNRESET" });
	await Promise.resolve();
	assert.equal(requests.length, 1);
	w.route(next);
	w.wake();
	assert.equal(requests[0]!.aborted, false);
	w.open();
	await ended;
	assert.equal(requests[0]!.aborted, true);
	await assert.rejects(old.lookup("another.example"), { code: "ECONNRESET" });
	assert.equal(requests.length, 1, "the old resolver made no more requests");
	assert.deepEqual(Array.from(await w.card.lookup("fresh.example")), ["192.0.2.1"]);
	assert.equal(requests.length, 2, "the new resolver answered independently");
});

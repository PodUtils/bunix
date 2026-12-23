// SPDX-License-Identifier: 0BSD
// The client of the forward road against the relay itself: podrelay of the
// podcrates release that inputs.lock.json pins, on this machine. It shows a
// change of the contract that the doubles of forward.test.ts cannot show.
//   sh scripts/setup.sh podrelay; PODRELAY=.work/podrelay node --test net/test/relay.test.ts

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import net from "node:net";
import { after, before, test } from "node:test";
import { CONTRACT, forward } from "../src/forward.ts";
import { guestNet, type GuestNet } from "../src/guest.ts";
import type { NetError, Transport } from "../src/transport.ts";
import { Guest } from "./memory.ts";
import { freePort, podrelay, type Podrelay } from "./podrelay.ts";

const PODRELAY = process.env.PODRELAY, skip = PODRELAY ? false : "PODRELAY is not set";
const LOCAL = "127.0.0.1";

/** WebSocketStream of a browser over the WebSocket of Node. */
class NodeStream {
	opened: Promise<{ readable: ReadableStream; writable: WritableStream }>;
	closed: Promise<{ closeCode: number; reason: string }>;
	#socket: WebSocket;
	constructor(url: string) {
		// A browser always says of which page it is, and the page cannot stop that.
		const socket = (this.#socket = new WebSocket(url, { headers: { Origin: "https://bunix.example" } } as unknown as string[]));
		socket.binaryType = "arraybuffer";
		let out!: ReadableStreamDefaultController;
		const readable = new ReadableStream({ start: (c) => { out = c; } });
		this.opened = new Promise((resolve, reject) => {
			socket.onopen = () => resolve({ readable, writable: new WritableStream({ write: (m) => socket.send(m) }) });
			socket.onerror = () => reject(new Error("WebSocketError"));
		});
		this.opened.catch(() => {});
		socket.onmessage = (e) => out.enqueue(e.data);
		this.closed = new Promise((resolve) => {
			socket.onclose = (e) => {
				try { out.close(); } catch { /* It is closed. */ }
				resolve({ closeCode: e.code, reason: e.reason });
			};
		});
	}
	close(info?: { closeCode?: number }): void { this.#socket.close(info?.closeCode); }
}

const stop: (() => void)[] = [];
let relay = "", transport: Transport, backend: GuestNet;

async function target(on: (socket: net.Socket) => void): Promise<number> {
	const server = net.createServer((s) => { on(s.on("error", () => {})); }).listen(0, LOCAL);
	await once(server, "listening");
	stop.push(() => server.close());
	return (server.address() as net.AddressInfo).port;
}
let get: Podrelay["get"];

before(async () => {
	if (skip) return;
	const server = await podrelay(PODRELAY!);
	stop.push(server.stop);
	relay = server.host;
	get = server.get;
	Object.assign(globalThis, { WebSocketStream: NodeStream });
	const { token } = await (await get("/v1/mint", "POST")).json() as { token: string };
	transport = forward({ hosts: () => [relay], token: async () => token, resolve: async () => ({ addresses: [], ttl: 1 }) });
	backend = guestNet(transport, { eagerPorts: [] });
});
after(() => {
	backend?.close();
	for (const f of stop.reverse()) f();
});

test("the contract is the one that the client was written for", { skip }, async () => {
	const health = await (await get("/health")).json() as { contract: string };
	assert.equal(health.contract, CONTRACT);
	const text = await (await get("/llms-full.txt")).text();
	for (const words of ["target closed before sending anything", "idle timeout", "session byte cap", "?token="]) assert.ok(text.includes(words), words);
});

test("20 MB come back with their sum, and the end of the target is a good end", { skip }, async () => {
	const bytes = randomBytes(20 << 20), port = await target((s) => { s.once("data", () => s.end(bytes)); });
	const guest = new Guest(), conn = (guest.closes = backend.connect({ host: LOCAL, port }, guest));
	conn.write(Buffer.from("send"));
	await guest.until(() => guest.log.includes("close"), 20_000);
	const sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
	assert.equal(sum(Buffer.concat(guest.parts)), sum(bytes));
});

test("an upload arrives whole", { skip }, async () => {
	const sent = randomBytes(5 << 20);
	let got = 0;
	const port = await target((s) => { s.on("data", (d) => { if ((got += d.length) === sent.length) s.end("all"); }); });
	const guest = new Guest(), conn = (guest.closes = backend.connect({ host: LOCAL, port }, guest));
	for (let i = 0; i < sent.length; i += 60_000) conn.write(new Uint8Array(sent.subarray(i, i + 60_000)));
	await guest.until(() => guest.log.includes("close"), 20_000);
	assert.deepEqual([got, guest.text, conn.buffered], [sent.length, "all", 0]);
});

test("a server that takes a request and breaks the connection gets it once", { skip }, async () => {
	let requests = 0;
	const port = await target((s) => { s.once("data", () => { requests++; s.resetAndDestroy(); }); });
	const guest = new Guest(), conn = (guest.closes = backend.connect({ host: LOCAL, port }, guest));
	conn.write(Buffer.from("pay"));
	await guest.until(() => guest.log.includes("close") || guest.error !== null, 20_000);
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(requests, 1);
});

test("a closed port is refused", { skip }, async () => {
	const guest = new Guest();
	backend.connect({ host: LOCAL, port: await freePort() }, guest);
	await guest.until(() => guest.error !== null, 20_000);
	assert.deepEqual([(guest.error as NetError).code, (guest.error as NetError).why], ["ECONNREFUSED", "target-unreached"]);
});

test("a token that the relay does not take opens nothing", { skip }, async () => {
	const bad = forward({ hosts: () => [relay], token: async () => "not-a-token", resolve: transport.resolve }), states: string[] = [];
	bad.onLink = (l) => states.push(l.state);
	const channel = bad.open({ proto: "tcp", host: LOCAL, port: 9 }, 1000, { opened: () => states.push("opened"), data() {}, sent() {}, ended() {}, closed() {} });
	while (!states.includes("down")) await new Promise((r) => setTimeout(r, 20));
	channel.reset();
	bad.close();
	assert.ok(!states.includes("opened"));
});

test("the end of one side: the target hears it where the relay takes the frame, and else nobody claims a good end", { skip }, async (t) => {
	const doc = await (await get("/relays.json")).json() as { forward?: { end?: string } }, takes = doc.forward?.end === "frame";
	t.diagnostic(takes ? "this relay takes the end frame" : "this relay does not know the end frame");
	const port = await target((s) => {
		let n = 0;
		s.on("data", (d) => { n += d.length; }).on("end", () => setTimeout(() => s.end(`took ${n}`), 300));
	});
	const guest = new Guest(), conn = backend.connect({ host: LOCAL, port }, guest);
	conn.write(Buffer.alloc(300_000));
	conn.end();
	if (takes) {
		await guest.until(() => guest.log.includes("close") || guest.log.includes("error"));
		assert.deepEqual([guest.text, guest.log], ["took 300000", ["connect", "end", "close"]]);
	} else {
		await new Promise((r) => setTimeout(r, 1500));
		assert.deepEqual([guest.text, guest.log], ["", ["connect"]]);
		conn.destroy?.();
	}
});

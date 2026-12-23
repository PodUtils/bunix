// SPDX-License-Identifier: 0BSD
// The guest's backend over the sockets of the host, with real servers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import dgram from "node:dgram";
import { once } from "node:events";
import net from "node:net";
import { after, test } from "node:test";
import { guestNet } from "../src/guest.ts";
import { nodeSockets } from "../src/node.ts";
import type { NetError } from "../src/transport.ts";
import { Guest, ticks } from "./memory.ts";

const servers: net.Server[] = [];
after(() => servers.forEach((s) => s.close()));
async function listen(on: (socket: net.Socket) => void): Promise<number> {
	const server = net.createServer({ allowHalfOpen: true }, (socket) => {
		socket.on("error", () => {}); // The guest can reset a connection.
		on(socket);
	});
	servers.push(server);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return (server.address() as net.AddressInfo).port;
}
const host = "127.0.0.1";

test("half-close: the answer comes after the end of the guest", async () => {
	const port = await listen((s) => {
		let got = "";
		s.on("data", (d) => { got += d; }).on("end", () => s.end(`got ${got}`));
	});
	const backend = guestNet(nodeSockets()), guest = new Guest();
	const conn = backend.connect({ host, port }, guest);
	conn.write(Buffer.from("hi\n"));
	conn.end();
	await guest.until(() => guest.log.includes("close"));
	assert.equal(guest.text, "got hi\n");
	assert.deepEqual(guest.log, ["connect", "end", "close"]);
	backend.close();
});

test("a slow guest: held bytes stay under the window, and the sum is correct", async () => {
	const size = 64 << 20, chunk = Buffer.alloc(1 << 16, 7), sent = createHash("sha256"), got = createHash("sha256");
	const port = await listen((s) => {
		let left = size;
		const more = () => {
			while (left > 0) {
				left -= chunk.length;
				sent.update(chunk);
				if (!s.write(chunk)) return void s.once("drain", more);
			}
			s.end();
		};
		more();
	});
	const backend = guestNet(nodeSockets()), guest = new Guest();
	const conn = backend.connect({ host, port }, guest);
	guest.onData = (d) => { guest.bytes += d.length; got.update(d); };
	let most = 0;
	conn.pause();
	for (let i = 0; i < 20; i++) {
		await ticks(10);
		most = Math.max(most, backend.stats().held);
	}
	assert.ok(most > 0 && most <= 256 * 1024, `${most} bytes held`);
	conn.resume();
	await guest.until(() => guest.log.includes("end"), 20_000);
	assert.equal(guest.bytes, size);
	assert.equal(got.digest("hex"), sent.digest("hex"));
	conn.destroy();
	backend.close();
});

test("an upload counts down `buffered` and tells of each drain", async () => {
	let bytes = 0;
	const port = await listen((s) => { s.on("data", (d) => { bytes += d.length; }).on("end", () => s.end()); });
	const backend = guestNet(nodeSockets()), guest = new Guest();
	const conn = backend.connect({ host, port }, guest);
	for (let i = 0; i < 256; i++) conn.write(new Uint8Array(16384));
	assert.equal(conn.buffered, 256 * 16384);
	conn.end();
	await guest.until(() => guest.log.includes("close"));
	assert.equal(bytes, 256 * 16384);
	assert.equal(conn.buffered, 0);
	assert.ok(guest.drains > 0);
	backend.close();
});

test("a refused port gives ECONNREFUSED; a reset gives ECONNRESET", async () => {
	const port = await listen((s) => s.resetAndDestroy());
	const backend = guestNet(nodeSockets()), refused = new Guest(), reset = new Guest();
	backend.connect({ host, port: 1 }, refused);
	backend.connect({ host, port }, reset);
	await refused.until(() => refused.log.includes("error"));
	await reset.until(() => reset.log.includes("error"));
	assert.equal((refused.error as NetError).code, "ECONNREFUSED");
	assert.equal((reset.error as NetError).code, "ECONNRESET");
	backend.close();
});

test("a reset just after the end closes the socket", async () => {
	let gone = 0;
	// The server writes for ever: it learns of a closed socket, and never of one that leaked.
	const port = await listen((s) => {
		const more = () => { while (!s.destroyed && s.write(Buffer.alloc(65536))); };
		s.on("drain", more).on("close", () => { gone++; });
		s.resume();
		more();
	});
	const transport = nodeSockets();
	for (let i = 0; i < 10; i++) {
		await new Promise<void>((resolve) => {
			const channel = transport.open({ proto: "tcp", host, port, others: [] }, 1000, {
				opened() {
					channel.send(Buffer.from("x"));
					channel.end();
					channel.reset();
					resolve();
				},
				data() {}, sent() {}, ended() {}, closed() {},
			});
		});
	}
	for (let i = 0; i < 300 && gone < 10; i++) await new Promise((r) => setTimeout(r, 10));
	assert.equal(gone, 10);
	transport.close();
});

test("UDP to a real server", async () => {
	const server = dgram.createSocket("udp4");
	server.on("message", (m, from) => server.send(m, from.port, from.address));
	server.bind(0, host);
	await once(server, "listening");
	const backend = guestNet(nodeSockets());
	const answer = await new Promise<Uint8Array>((resolve, reject) => {
		const s = backend.udp({ host, port: server.address().port }, { onMessage: resolve, onClose: reject });
		s.send(Buffer.from("ping"));
	});
	assert.equal(Buffer.from(answer).toString(), "ping");
	server.close();
	backend.close();
});

// SPDX-License-Identifier: 0BSD
// A network line of a known speed between the browser and the Internet: an HTTP
// proxy (CONNECT only) on this host. All of the browser goes through it, also
// its workers and WebSockets, which the network emulation of DevTools leaves
// out in part. It counts the bytes of each host, as they are on the line: with
// TLS and compression.
//
// The line has one queue for each direction, so all connections share its
// speed. A new connection costs one round trip, as TCP does. Not in the model:
// the slow start of TCP, lost packets, and DNS.
import { createServer } from "node:http";
import { connect } from "node:net";
import { now } from "./host.mjs";

const PART = 16 * 1024;
/** Bytes that may wait in the queue of one connection before its source stops. */
const WAIT = 256 * 1024;

class Direction {
	constructor(bytesPerMs, delayMs) {
		Object.assign(this, { bytesPerMs, delayMs, free: 0, queue: [], timer: null });
	}

	/** Call deliver(part) when the last bit of the part has arrived. */
	send(data, deliver) {
		if (!this.bytesPerMs && !this.delayMs) return deliver(data);
		for (let i = 0; i < data.length; i += PART) {
			const part = data.subarray(i, i + PART);
			this.free = Math.max(this.free, now()) + (this.bytesPerMs ? part.length / this.bytesPerMs : 0);
			this.queue.push({ at: this.free + this.delayMs, part, deliver });
		}
		this.timer ??= setTimeout(this.#run, 0);
	}

	#run = () => {
		this.timer = null;
		// Timers of Windows can be late by 15 ms. That changes the delay of a
		// part, not the speed of the line: "at" does not come from the timer.
		const due = now();
		while (this.queue.length && this.queue[0].at <= due) {
			const { part, deliver } = this.queue.shift();
			deliver(part);
		}
		if (this.queue.length) this.timer = setTimeout(this.#run, Math.max(0, Math.ceil(this.queue[0].at - now())));
	};
}

export class Line {
	/** mbit: speed in each direction, 0 = no limit. rttMs: added round trip. */
	constructor({ mbit = 0, rttMs = 0 } = {}) {
		Object.assign(this, { mbit, rttMs, hosts: new Map(), sockets: new Set(), lastAt: now() });
		this.down = new Direction(mbit * 125, rttMs / 2);
		this.up = new Direction(mbit * 125, rttMs / 2);
	}

	async open() {
		this.server = createServer((req, res) => res.writeHead(501).end());
		this.server.on("connect", (req, client, head) => this.#connect(req.url, client, head));
		await new Promise((done) => this.server.listen(0, "127.0.0.1", done));
		this.flag = `--proxy-server=http://127.0.0.1:${this.server.address().port}`;
		return this;
	}

	#connect(address, client, head) {
		const [, host, port] = /^\[?(.*?)\]?:(\d+)$/.exec(address);
		const count = this.hosts.get(host) ?? { connections: 0, down: 0, up: 0 };
		this.hosts.set(host, count);
		count.connections++;
		const server = connect({ host, port: Number(port), noDelay: true });
		client.setNoDelay(true);
		this.sockets.add(client).add(server);
		const end = () => {
			client.destroy();
			server.destroy();
			this.sockets.delete(client);
			this.sockets.delete(server);
		};
		client.on("error", end).on("close", end).on("end", end).on("drain", () => this.#goOn(server, client));
		server.on("error", end).on("drain", () => this.#goOn(client, server));
		server.on("connect", () => {
			setTimeout(() => client.write("HTTP/1.1 200 OK\r\n\r\n"), this.rttMs);
			if (head.length) this.#pass(this.up, head, server, client, () => (count.up += head.length));
			client.on("data", (d) => this.#pass(this.up, d, server, client, () => (count.up += d.length)));
			server.on("data", (d) =>
				this.#pass(this.down, d, client, server, (n) => {
					count.down += n;
					this.lastAt = now();
					count.lastAt = this.lastAt;
				}),
			);
			server.on("end", () => this.down.send(Buffer.alloc(1), () => client.end()));
		});
	}

	#pass(direction, data, to, from, counted) {
		from.waits = (from.waits ?? 0) + data.length;
		if (from.waits > WAIT) from.pause();
		direction.send(data, (part) => {
			counted(part.length);
			if (!to.destroyed) to.write(part);
			from.waits -= part.length;
			this.#goOn(from, to);
		});
	}

	#goOn(from, to) {
		if (from.waits <= WAIT / 2 && !to.writableNeedDrain) from.resume();
	}

	/** Bytes that arrived in the browser: { host: bytes }. */
	bytes = () => Object.fromEntries([...this.hosts].map(([h, c]) => [h, c.down]));

	async close() {
		for (const s of this.sockets) s.destroy();
		await new Promise((done) => this.server.close(done));
	}
}

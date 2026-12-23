// SPDX-License-Identifier: 0BSD
// A network line of a known speed between the browser and the Internet: an HTTP
// proxy on this host (CONNECT, and http for a site on this machine). All of the browser goes through it, also
// its workers and WebSockets, which the network emulation of DevTools leaves
// out in part. It counts the bytes of each host, as they are on the line: with
// TLS and compression.
//
// The line has one queue for each direction, so all connections share its
// speed. A new connection costs one round trip, as TCP does. The round trip is
// added to that of the real way to the server, which stays (realMs of each
// host: the time of its connections). Not in the model: the slow start of TCP on
// the added part, lost packets, and DNS. The browser cannot use HTTP/3 here.
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { now } from "./host.mjs";

const PART = 16 * 1024;
/** Bytes that may wait in the queue of one connection before its source stops. */
const WAIT = 256 * 1024;

/**
 * Call f at this time. A timer of Windows is late by up to 16 ms, and a round
 * trip has two of them, so 40 ms were 40 to 62 ms. There the last 17 ms are a
 * loop that also serves the sockets. It needs one CPU, and keepAway() holds it
 * away from the measured ones.
 */
const LATE = process.platform === "win32" ? 17 : 0;
function at(time, f) {
	const left = time - now();
	if (left > LATE) return void setTimeout(() => at(time, f), Math.ceil(left - LATE));
	setImmediate(left > 0 ? () => at(time, f) : f);
}

class Direction {
	constructor(bytesPerMs, delayMs) {
		Object.assign(this, { bytesPerMs, delayMs, free: 0, queue: [], waits: false });
	}

	/** Call deliver(part) when the last bit of the part has arrived. */
	send(data, deliver) {
		if (!this.bytesPerMs && !this.delayMs) return deliver(data);
		for (let i = 0; i < data.length; i += PART) {
			const part = data.subarray(i, i + PART);
			this.free = Math.max(this.free, now()) + (this.bytesPerMs ? part.length / this.bytesPerMs : 0);
			this.queue.push({ at: this.free + this.delayMs, part, deliver });
		}
		if (!this.waits) at(this.queue[0].at, this.#run);
		this.waits = true;
	}

	#run = () => {
		// A late call changes the delay of a part, not the speed of the line:
		// "at" does not come from the clock of the timer.
		const due = now();
		while (this.queue.length && this.queue[0].at <= due) {
			const { part, deliver } = this.queue.shift();
			deliver(part);
		}
		this.waits = this.queue.length > 0;
		if (this.waits) at(this.queue[0].at, this.#run);
	};
}

export class Line {
	/** mbit: speed in each direction, 0 = no limit. rttMs: added round trip. offline: no connection works. */
	constructor({ mbit = 0, rttMs = 0, offline = false } = {}) {
		Object.assign(this, { mbit, rttMs, offline, hosts: new Map(), sockets: new Set(), lastAt: now() });
		this.down = new Direction(mbit * 125, rttMs / 2);
		this.up = new Direction(mbit * 125, rttMs / 2);
	}

	async open() {
		this.server = createServer((req, res) => (this.offline ? req.destroy() : this.#plain(req, res)));
		this.server.on("connect", (req, client, head) => (this.offline ? client.destroy() : this.#connect(req.url, client, head)));
		await new Promise((done) => this.server.listen(0, "127.0.0.1", done));
		this.flag = `--proxy-server=http://127.0.0.1:${this.server.address().port}`;
		return this;
	}

	#count(host) {
		const count = this.hosts.get(host) ?? { connections: 0, down: 0, up: 0, realMs: [] };
		this.hosts.set(host, count);
		count.connections++;
		return count;
	}

	/** http without TLS, for a site on this machine: each request goes alone, and its answer over the same line. */
	#plain(req, res) {
		const url = new URL(req.url), count = this.#count(url.hostname), { "proxy-connection": _, ...headers } = req.headers;
		this.up.send(Buffer.alloc(400), () => {
			const out = request(url, { method: req.method, headers }, (r) => {
				res.writeHead(r.statusCode, r.rawHeaders);
				res.on("drain", () => this.#goOn(r, res));
				r.on("data", (d) => this.#pass(this.down, d, res, r, (n) => {
					count.down += n;
					this.lastAt = count.lastAt = now();
				}));
				r.on("end", () => this.down.send(Buffer.alloc(1), () => res.end()));
				r.on("error", () => res.destroy());
			});
			out.on("error", () => res.destroy());
			res.on("close", () => out.destroy());
			req.pipe(out);
		});
	}

	#connect(address, client, head) {
		const [, host, port] = /^\[?(.*?)\]?:(\d+)$/.exec(address);
		const count = this.#count(host);
		const asked = now();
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
			count.realMs.push(now() - asked);
			at(now() + this.rttMs, () => client.write("HTTP/1.1 200 OK\r\n\r\n"));
			if (head.length) this.#pass(this.up, head, server, client, (n) => (count.up += n));
			client.on("data", (d) => this.#pass(this.up, d, server, client, (n) => (count.up += n)));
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
			if (to.destroyed) return;
			counted(part.length);
			if (!to.write(part)) from.pause();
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

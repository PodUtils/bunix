// SPDX-License-Identifier: 0BSD
// A transport over the sockets of the host: Node, or the native part of a
// browser that we ship. It needs no relay.

import dgram from "node:dgram";
import dns from "node:dns/promises";
import net from "node:net";
import { NetError, type Channel, type ChannelEvents, type FailCode, type Target, type Transport } from "./transport.ts";

const KNOWN = new Set(["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ECONNRESET", "EACCES"]);
const LATER = new Set(["ENETUNREACH", "ENETDOWN"]);

function fail(error: NodeJS.ErrnoException): NetError {
	const code = error.code ?? "";
	return new NetError(KNOWN.has(code) ? (code as FailCode) : LATER.has(code) ? "EHOSTUNREACH" : "EIO", error.message);
}

function tcp(target: Target, first: number, ev: ChannelEvents): Channel {
	const socket = new net.Socket({ allowHalfOpen: true });
	let credit = first, over: Buffer | null = null, farEnded = false, told = false, dead = false;
	const settle = () => {
		if (farEnded && !over && !told && !dead) {
			told = true;
			ev.ended();
		}
	};
	/** Give what the credit allows, keep the rest and stop the socket. */
	const give = (bytes: Buffer) => {
		const now = Math.min(credit, bytes.length);
		over = now < bytes.length ? bytes.subarray(now) : null;
		credit -= now;
		if (!credit) socket.pause();
		if (now) ev.data(now === bytes.length ? bytes : bytes.subarray(0, now));
	};
	socket.setNoDelay(true);
	socket.on("connect", () => ev.opened());
	socket.on("data", give);
	socket.on("end", () => { farEnded = true; settle(); });
	socket.on("error", (error) => {
		if (dead) return;
		dead = true;
		ev.closed(fail(error));
	});
	socket.on("close", () => {
		settle();
		if (dead) return;
		dead = true;
		ev.closed(null);
	});
	socket.connect({ host: target.host, port: target.port });
	return {
		send(bytes) { if (!dead) socket.write(bytes, (error) => { if (!error) ev.sent(bytes.length); }); },
		credit(count) {
			credit += count;
			if (over) give(over);
			if (credit && !dead) socket.resume();
			settle();
		},
		end() { socket.end(); },
		reset() {
			dead = true;
			// libuv refuses a reset while the end of the socket is on its way, and
			// Node then keeps the descriptor for ever.
			if (socket.writableEnded && !socket.writableFinished) socket.destroy();
			else socket.resetAndDestroy();
		},
	};
}

function udp(target: Target, ev: ChannelEvents): Channel {
	const socket = dgram.createSocket(net.isIPv6(target.host) ? "udp6" : "udp4");
	let ready = false, dead = false;
	const early: Uint8Array[] = [];
	const stop = (error: NetError | null) => {
		if (dead) return;
		dead = true;
		socket.close();
		ev.closed(error);
	};
	const put = (bytes: Uint8Array) => socket.send(bytes, () => ev.sent(bytes.length));
	socket.on("message", (bytes) => { if (!dead) ev.data(bytes); });
	socket.on("error", (error) => stop(fail(error)));
	socket.connect(target.port, target.host, () => {
		if (dead) return;
		ready = true;
		ev.opened();
		early.splice(0).forEach(put);
	});
	return {
		send(bytes) {
			if (dead) return;
			if (ready) put(bytes);
			else if (early.length < 64) early.push(bytes);
		},
		credit() {},
		end() {},
		reset() {
			if (dead) return;
			dead = true;
			socket.close();
		},
	};
}

export function nodeSockets(): Transport {
	const open = new Set<Channel>();
	let closed = false;
	return {
		get link() { return { state: closed ? "closed" as const : "up" as const, rttMs: 0 }; },
		onLink: null,
		udp: true,
		headroom: 0,
		bounded: true,
		open(target, credit, events) {
			const ev: ChannelEvents = { ...events, closed(error) { open.delete(channel); events.closed(error); } };
			const inner = target.proto === "tcp" ? tcp(target, credit, ev) : udp(target, ev);
			const channel: Channel = { ...inner, reset() { open.delete(channel); inner.reset(); } };
			open.add(channel);
			return channel;
		},
		async resolve(name, family) {
			try {
				const records = family === 4 ? await dns.resolve4(name, { ttl: true }) : await dns.resolve6(name, { ttl: true });
				return { addresses: records.map((r) => r.address), ttl: Math.min(...records.map((r) => r.ttl)) };
			} catch (error) {
				const { code, message } = error as NodeJS.ErrnoException;
				if (code === "ENODATA") return { addresses: [], ttl: 60 };
				throw new NetError(code === "ENOTFOUND" ? "ENOTFOUND" : "EAGAIN", message);
			}
		},
		close() {
			closed = true;
			for (const channel of [...open]) channel.reset();
		},
	};
}

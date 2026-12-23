// SPDX-License-Identifier: 0BSD
// A transport over a network backend of unkernel as it is. The backend can
// ignore a pause (its Wisp client does), so the page must cut a connection
// that sends too much: `bounded` is false. wisp.ts is the better way where
// the browser has WebSocketStream.

import { NetError, type Channel, type ChannelEvents, type Target, type Transport } from "./transport.ts";
import type { NetBackend, NetConnection } from "./unkernel.ts";

function fail(error: Error): NetError {
	const refused = (error as { code?: string }).code === "ECONNREFUSED";
	return error instanceof NetError ? error : new NetError(refused ? "ECONNREFUSED" : "ECONNRESET", error.message);
}

/** `ready`: the way is open, or never opens. `blocked`: the server has no UDP. `gone`: the socket ended, by either side. */
export function datagrams(backend: NetBackend, target: Target, ev: ChannelEvents, on: { ready?: Promise<unknown>; blocked: () => void; gone?: () => void }): Channel {
	let over = false;
	const leave = () => {
		if (over) return false;
		over = true;
		on.gone?.();
		return true;
	};
	const socket = backend.udp!({ host: target.host, port: target.port }, {
		onMessage: (bytes) => { if (!over) ev.data(bytes); },
		// Each failure must reach the guest, or its program waits for nothing. It can come before udp() returns.
		onClose: (error) => queueMicrotask(() => {
			if (!leave()) return;
			if (/blocked|invalid/.test(error?.message ?? "")) on.blocked();
			ev.closed(error && new NetError("ECONNREFUSED", error.message));
		}),
	});
	(on.ready ?? Promise.resolve()).then(() => queueMicrotask(() => { if (!over) ev.opened(); }), (error: NetError) => { if (leave()) ev.closed(error); });
	return {
		send(bytes) { if (!over) socket.send(bytes); },
		credit() {}, end() {},
		reset() { if (leave()) socket.close(); },
	};
}

export function fromBackend(backend: NetBackend, resolve?: Transport["resolve"]): Transport {
	let closed = false, udpWorks = !!backend.udp;
	return {
		get link() { return { state: closed ? "closed" as const : "up" as const, rttMs: 0 }; },
		onLink: null,
		get udp() { return udpWorks; },
		headroom: 0,
		bounded: false,
		open(target, _credit, ev) {
			if (target.proto === "udp") return datagrams(backend, target, ev, { blocked: () => { udpWorks = false; } });
			let told = 0, total = 0, over = false;
			const drained = () => {
				const gone = total - (conn?.buffered ?? 0) - told;
				told += gone;
				if (gone > 0) ev.sent(gone);
			};
			let conn: NetConnection | undefined;
			conn = backend.connect({ host: target.host, port: target.port }, {
				onConnect: () => ev.opened(),
				onData: (bytes) => ev.data(bytes),
				onEnd: () => ev.ended(),
				onDrain: drained,
				onClose: (error) => {
					if (over) return;
					over = true;
					if (error) return ev.closed(fail(error));
					ev.closed(conn?.buffered ? new NetError("ECONNRESET", "the target closed before it took each byte", "relay-lost") : null);
				},
			});
			return {
				send(bytes) {
					total += bytes.length;
					conn.write(bytes);
				},
				credit() {},
				end: () => conn.end(),
				reset() {
					over = true;
					conn.destroy();
				},
			};
		},
		resolve: resolve ?? (async (name, family) => {
			if (family === 6) return { addresses: [], ttl: 60 };
			try {
				return { addresses: await backend.lookup(name), ttl: 60 };
			} catch (error) {
				throw new NetError((error as { code?: string }).code === "ENOTFOUND" ? "ENOTFOUND" : "EAGAIN", (error as Error).message ?? "lookup failed");
			}
		}),
		close() {
			closed = true;
			backend.close?.();
		},
	};
}

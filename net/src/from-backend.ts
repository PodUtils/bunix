// SPDX-License-Identifier: 0BSD
// A transport over a network backend of unkernel as it is. The backend can
// ignore a pause (its Wisp client does), so the page must cut a connection
// that sends too much: `bounded` is false. wisp.ts is the better way where
// the browser has WebSocketStream.

import { NetError, type Transport } from "./transport.ts";
import type { NetBackend } from "./unkernel.ts";

function fail(error: Error): NetError {
	const refused = (error as { code?: string }).code === "ECONNREFUSED";
	return error instanceof NetError ? error : new NetError(refused ? "ECONNREFUSED" : "ECONNRESET", error.message);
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
			if (target.proto === "udp") {
				let gone = false;
				queueMicrotask(() => { if (!gone) ev.opened(); });
				const socket = backend.udp!({ host: target.host, port: target.port }, {
					onMessage: (bytes) => ev.data(bytes),
					// Each failure must reach the guest, or its program waits for nothing.
					onClose: (error) => {
						if (/blocked|invalid/.test(error?.message ?? "")) udpWorks = false;
						gone = true;
						ev.closed(error && new NetError("ECONNREFUSED", error.message));
					},
				});
				return { send: (bytes) => socket.send(bytes), credit() {}, end() {}, reset: () => { gone = true; socket.close(); } };
			}
			let told = 0, total = 0, over = false;
			const drained = () => {
				const gone = total - conn.buffered - told;
				told += gone;
				if (gone > 0) ev.sent(gone);
			};
			const conn = backend.connect({ host: target.host, port: target.port }, {
				onConnect: () => ev.opened(),
				onData: (bytes) => ev.data(bytes),
				onEnd: () => ev.ended(),
				onDrain: drained,
				onClose: (error) => {
					if (over) return;
					over = true;
					ev.closed(error && fail(error));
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

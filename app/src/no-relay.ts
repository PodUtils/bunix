// SPDX-License-Identifier: 0BSD
// The transport of a page that has no relay: names work, connections do not.
// The guest gets "no route to host", and the page learns what it wanted.

import { NetError, type Transport } from "../../net/src/transport.ts";

export interface Refused {
	host: string;
	port: number;
	count: number;
}

export function noRelay(resolve: Transport["resolve"], onRefused: (r: Refused) => void): Transport {
	let count = 0, closed = false;
	return {
		get link() { return { state: closed ? "closed" as const : "idle" as const, rttMs: 0 }; },
		onLink: null,
		udp: false,
		headroom: 0,
		bounded: true,
		open(target, _credit, ev) {
			let over = false;
			onRefused({ host: target.host, port: target.port, count: ++count });
			// No event before open() returns.
			queueMicrotask(() => {
				if (over) return;
				over = true;
				ev.closed(new NetError("EHOSTUNREACH", "no relay is set"));
			});
			return { send() {}, credit() {}, end() {}, reset() { over = true; } };
		},
		resolve,
		close() { closed = true; },
	};
}

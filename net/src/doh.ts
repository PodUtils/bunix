// SPDX-License-Identifier: 0BSD
// Names over HTTPS (RFC 8484), from the page itself. The guest gets real
// addresses, and a name that does not exist fails as it must, also with a
// transport that has no DNS (Wisp).

import { addresses, question } from "./dns.ts";
import { NetError, type Answer, type Transport } from "./transport.ts";

/** Public resolvers that let each page read their answers (examined 2026-12-23). */
export const RESOLVERS = ["https://cloudflare-dns.com/dns-query", "https://dns.google/dns-query", "https://dns.quad9.net/dns-query"];

const WAIT_MS = 4000;

export interface DohOptions {
	servers?: readonly string[];
	fetch?: typeof fetch;
	/** Ends all lookups for a retired network card. */
	signal?: AbortSignal;
}

/** `resolve` of a transport, over HTTPS. The server that answered last is asked first. */
export function doh(options: DohOptions = {}): Transport["resolve"] {
	const servers = options.servers ?? RESOLVERS, doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
	let first = 0;
	return async (name, family) => {
		options.signal?.throwIfAborted();
		const text = btoa(String.fromCharCode(...question(name, family)));
		const query = text.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		let last: unknown;
		for (let i = 0; i < servers.length; i++) {
			const at = (first + i) % servers.length;
			let answer: Answer;
			try {
				const timeout = AbortSignal.timeout(WAIT_MS);
				const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
				const response = await doFetch(`${servers[at]}?dns=${query}`, {
					credentials: "omit", referrerPolicy: "no-referrer", signal,
				});
				if (!response.ok) throw new Error(`status ${response.status}`);
				answer = addresses(new Uint8Array(await response.arrayBuffer()), family);
			} catch (error) {
				options.signal?.throwIfAborted();
				if ((error as NetError).code === "ENOTFOUND") throw error;
				last = error;
				continue;
			}
			options.signal?.throwIfAborted();
			first = at;
			return answer;
		}
		throw new NetError("EAGAIN", `${name}: no resolver answered: ${(last as Error)?.message}`);
	};
}

// SPDX-License-Identifier: 0BSD
// Names of the guest: real addresses from the transport, with a cache. The
// guest's stack has IPv4 only. A host with IPv6 addresses alone gets a
// stand-in address of 198.18.0.0/16, which `real` changes back. So does a
// name that a rule of the page names: the rule then sees the name, and not an
// address that other names can share.
//
// A guest can keep a stand-in address longer than the page lives, in the
// saved memory of its machine. So the address comes from a hash of what it
// stands for, and one that this page did not give is refused. What remains:
// two names of one hash (1 of 65534 pairs) that come in another order after a
// new start change their addresses.

import { NetError, type Answer, type Transport } from "./transport.ts";

const TTL_LEAST = 5, TTL_MOST = 300, TTL_MISS = 10;
/** An old answer is better than none while the link is down. */
const STALE_MS = 3600_000;
const ENTRIES = 1024;
const STAND_IN = (198 << 24 | 18 << 16) >>> 0;
/** The addresses of a /16 without its first and last. */
const ROOM = (1 << 16) - 2;

interface Entry {
	addresses: string[];
	missing: boolean;
	until: number;
}

export const isIPv4 = (text: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(text);
export const quad = (n: number): string => `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;

/** A free address of the /16 at `base` for `text`: the same one each time, but for a collision. */
export function addressFor(text: string, base: number, taken: (address: string) => boolean): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
	for (let i = 0; i < ROOM; i++) {
		const address = quad((base + 1 + ((hash + i) % ROOM)) >>> 0);
		if (!taken(address)) return address;
	}
	throw new NetError("EAGAIN", "no stand-in address is free");
}

/** Keep the newest `ENTRIES` of a map in order of use. */
function keep<K, V>(map: Map<K, V>, key: K, value: V): void {
	map.delete(key);
	map.set(key, value);
	if (map.size > ENTRIES) map.delete(map.keys().next().value!);
}

export class Names {
	readonly #transport: Transport;
	readonly #cache = new Map<string, Entry>();
	readonly #asked = new Map<string, Promise<string[]>>();
	/** What can take the place of each address, and the name that it came with; no name: several did. */
	readonly #groups = new Map<string, { name: string; all: string[] }>();
	readonly #standIns = new Map<string, string>();
	readonly #standInOf = new Map<string, string>();

	constructor(transport: Transport) {
		this.#transport = transport;
	}

	/** IPv4 addresses of `name`; rejects with `code` `ENOTFOUND` when there are none. */
	lookup(name: string): Promise<string[]> {
		const key = name.toLowerCase().replace(/\.$/, "");
		if (isIPv4(key)) return Promise.resolve([key]);
		// The way of the rule finds the name itself: it can be one that only its network knows.
		if (this.#transport.named?.(key)) return new Promise((resolve) => resolve([this.#standIn(key)]));
		const entry = this.#cache.get(key);
		if (entry && entry.until > Date.now()) return this.#give(key, entry);
		const running = this.#asked.get(key);
		if (running) return running;
		const asked = this.#ask(key, entry).finally(() => this.#asked.delete(key));
		this.#asked.set(key, asked);
		return asked;
	}

	/**
	 * The address or the name to open for an address that the guest uses, and the
	 * others of its answer. It throws for a stand-in address of an earlier page.
	 */
	real(host: string): { host: string; others: readonly string[] } {
		if (host.startsWith("198.18.") && !this.#standIns.has(host)) throw new NetError("ECONNREFUSED", `${host} is not known; look the name up again`, "old-address");
		const at = this.#standIns.get(host) ?? host;
		return { host: at, others: (this.#groups.get(host)?.all ?? []).filter((a) => a !== host).map((a) => this.#standIns.get(a) ?? a) };
	}

	async #ask(key: string, old: Entry | undefined): Promise<string[]> {
		let answer: Answer;
		try {
			answer = await this.#transport.resolve(key, 4);
			// A real address that looks like a stand-in would mean what that one stands for.
			answer = { ttl: answer.ttl, addresses: answer.addresses.map((a) => (/^198\.1[89]\./.test(a) ? this.#standIn(a) : a)) };
			if (!answer.addresses.length) {
				const six = await this.#transport.resolve(key, 6);
				answer = { addresses: six.addresses.map((a) => this.#standIn(a)), ttl: six.ttl };
			}
		} catch (error) {
			if ((error as NetError).code === "ENOTFOUND") answer = { addresses: [], ttl: TTL_MISS };
			else if (old && !old.missing && old.until + STALE_MS > Date.now()) return old.addresses;
			else throw error;
		}
		const ttl = Math.min(TTL_MOST, Math.max(TTL_LEAST, answer.ttl));
		const entry = { addresses: answer.addresses, missing: !answer.addresses.length, until: Date.now() + ttl * 1000 };
		keep(this.#cache, key, entry);
		// Two names can share an address: only what is in both answers can take its place.
		for (const a of entry.addresses) {
			const old = this.#groups.get(a);
			keep(this.#groups, a, !old || old.name === key ? { name: key, all: entry.addresses } : { name: "", all: old.all.filter((b) => entry.addresses.includes(b)) });
		}
		return this.#give(key, entry);
	}

	#give(key: string, entry: Entry): Promise<string[]> {
		return entry.missing ? Promise.reject(new NetError("ENOTFOUND", `${key}: no such name`)) : Promise.resolve(entry.addresses);
	}

	/** `real`: an IPv6 address or a name. */
	#standIn(real: string): string {
		let four = this.#standInOf.get(real);
		if (!four) {
			four = addressFor(real, STAND_IN, (a) => this.#standIns.has(a));
			this.#standIns.set(four, real);
			this.#standInOf.set(real, four);
		}
		return four;
	}
}

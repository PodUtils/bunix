// SPDX-License-Identifier: 0BSD
// A SOCKS5 port on the gateway of the guest for each way out, answered in
// the page, for example 10.0.2.2:1081. A program or a router in the guest
// (podnet) can so name the way that it wants. The port is no socket of the
// machine, and no other tab or program reaches it.
//
// NetStack gives the gateway as 127.0.0.1 with its option `hostLoopback`.

import { NetError, type Channel, type ChannelEvents, type Target, type Transport } from "./transport.ts";

const GATEWAY = "127.0.0.1";
/** The replies of RFC 1928. */
const DONE = 0, REJECTED = 2, NO_HOST = 4, REFUSED = 5, NO_COMMAND = 7, NO_ADDRESS = 8;
const reply = (code: number) => Uint8Array.of(5, code, 0, 1, 0, 0, 0, 0, 0, 0);

const codeOf = (error: NetError | null): number =>
	error?.code === "ECONNREFUSED" ? REFUSED : error?.code === "EACCES" ? REJECTED : NO_HOST;

/** The target of a request, 0 while bytes are missing, or the code of a refusal. */
export function request(b: Uint8Array): { target: Target; length: number } | number {
	if (b.length < 5) return 0;
	const kind = b[3]!, from = kind === 3 ? 5 : 4, size = kind === 1 ? 4 : kind === 4 ? 16 : kind === 3 ? b[4]! : -1;
	if (b[0] !== 5 || size < 0) return NO_ADDRESS;
	const end = from + size;
	if (b.length < end + 2) return 0;
	if (b[1] !== 1) return NO_COMMAND;
	const raw = b.subarray(from, end);
	const host = kind === 3 ? new TextDecoder().decode(raw)
		: kind === 1 ? raw.join(".")
		: Array.from({ length: 8 }, (_, i) => ((raw[i * 2]! << 8) | raw[i * 2 + 1]!).toString(16)).join(":");
	return { target: { proto: "tcp", host, port: (b[end]! << 8) | b[end + 1]! }, length: end + 2 };
}

class Door implements Channel {
	readonly #way: Transport;
	readonly #events: ChannelEvents;
	#credit: number;
	#seen = new Uint8Array(0);
	#greeted = false;
	#inner: Channel | null = null;
	#ended = false;
	#over = false;

	constructor(way: Transport, credit: number, events: ChannelEvents) {
		this.#way = way;
		this.#credit = credit;
		this.#events = events;
		queueMicrotask(() => { if (!this.#over) events.opened(); });
	}

	/** The answers of the door count against the credit of the guest too. */
	#say(bytes: Uint8Array): void {
		this.#credit -= bytes.length;
		this.#events.data(bytes);
	}

	#refuse(code: number): void {
		if (this.#over) return;
		this.#over = true;
		this.#say(reply(code));
		this.#events.ended();
		this.#events.closed(null);
	}

	send(bytes: Uint8Array): void {
		if (this.#over) return;
		if (this.#inner) return this.#inner.send(bytes);
		const all = new Uint8Array(this.#seen.length + bytes.length);
		all.set(this.#seen);
		all.set(bytes, this.#seen.length);
		this.#seen = all;
		queueMicrotask(() => { if (!this.#over) this.#events.sent(bytes.length); });
		this.#step();
	}

	#step(): void {
		if (!this.#greeted) {
			if (this.#seen.length < 2 || this.#seen.length < 2 + this.#seen[1]!) return;
			this.#greeted = true;
			this.#seen = this.#seen.subarray(2 + this.#seen[1]!);
			this.#say(Uint8Array.of(5, 0));
		}
		const asked = request(this.#seen);
		if (asked === 0) return;
		if (typeof asked === "number") return this.#refuse(asked);
		const rest = this.#seen.subarray(asked.length), size = reply(DONE).length;
		let open = false, first = rest.length;
		// The reply comes first and takes its part of the credit.
		this.#inner = this.#way.open(asked.target, Math.max(0, this.#credit - size), {
			opened: () => {
				open = true;
				this.#say(reply(DONE));
			},
			data: (d) => this.#events.data(d),
			sent: (count) => {
				// The bytes behind the request were counted when they came.
				const known = Math.min(first, count);
				first -= known;
				if (count > known) this.#events.sent(count - known);
			},
			ended: () => this.#events.ended(),
			closed: (error) => {
				if (!open) return this.#refuse(codeOf(error));
				this.#over = true;
				this.#events.closed(error);
			},
		});
		if (rest.length) this.#inner.send(rest.slice());
		if (this.#ended) this.#inner.end();
	}

	credit(count: number): void {
		this.#credit += count;
		this.#inner?.credit(count);
	}
	end(): void {
		this.#ended = true;
		if (this.#inner) return this.#inner.end();
		if (this.#over) return;
		// The rest of the request does not come.
		this.#over = true;
		this.#events.ended();
		this.#events.closed(null);
	}
	reset(): void {
		this.#over = true;
		this.#inner?.reset();
	}
}

/** The gateway port of each way, by its name. The page keeps it with the machine. */
export type DoorPorts = Readonly<Record<string, number>>;
const FIRST_PORT = 1081;

/**
 * The ports for `names`. A saved name keeps its port, and the port of a way
 * that is gone goes to no other one: a rule in the guest never takes a way
 * that its owner did not name.
 */
export function doorPorts(names: readonly string[], saved: DoorPorts = {}): DoorPorts {
	const ports: Record<string, number> = { ...saved };
	let next = Math.max(FIRST_PORT - 1, ...Object.values(ports)) + 1;
	for (const name of names) ports[name] ??= next++;
	return ports;
}

/** The lines of these ways for /etc/bunix/wans, the file of the router in the guest (guest/bunix-wan). */
export const wansFile = (ports: DoorPorts, names: readonly string[]): string =>
	names.filter((name) => name in ports).map((name) => `${name} ${ports[name]} socks5h://10.0.2.2:${ports[name]}\n`).join("");

/** `inner`, with a door for each way of `ways` at its port; each other port of the gateway is refused. */
export function withDoors(inner: Transport, ports: DoorPorts, ways: (name: string) => Transport | undefined): Transport {
	return new Proxy(inner, {
		get(on, key) {
			// The page has one limit for all ways that cannot stop the far end.
			if (key === "bounded") return on.bounded && Object.keys(ports).every((name) => ways(name)?.bounded ?? true);
			if (key !== "open") {
				const value = Reflect.get(on, key, on);
				return typeof value === "function" ? value.bind(on) : value;
			}
			return (target: Target, credit: number, events: ChannelEvents): Channel => {
				if (target.host !== GATEWAY) return on.open(target, credit, events);
				const name = target.proto === "tcp" ? Object.keys(ports).find((n) => ports[n] === target.port) : undefined;
				const way = name === undefined ? undefined : ways(name);
				if (way) return new Door(way, credit, events);
				let gone = false;
				queueMicrotask(() => { if (!gone) events.closed(new NetError("ECONNREFUSED", `no door at port ${target.port}`, "no-door")); });
				return { send() {}, credit() {}, end() {}, reset() { gone = true; } };
			};
		},
		set: (on, key, value) => Reflect.set(on, key, value, on),
	});
}

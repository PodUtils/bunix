// SPDX-License-Identifier: 0BSD
// Several ways out at the same time. Each new connection goes to one way,
// by rule and by what the way did so far, and stays on it. When a way does
// not answer in its usual time, the next one starts beside it, and the first
// that opens carries the connection.
//
// There is no probe by the clock: a relay pays for each connection. A way
// shows its quality with the connections of the guest. A way that failed
// gets one of them again later, with another way beside it.

import { canOpen } from "./gate.ts";
import { NetError, type Answer, type Channel, type ChannelEvents, type Link, type LinkState, type Target, type Transport } from "./transport.ts";

export interface Uplink {
	/** A word for rules and for the page, for example `relay`. */
	name: string;
	transport: Transport;
	/**
	 * Ways of one tier share the connections; the next tier waits until no way
	 * of this one works. Default 0.
	 */
	tier?: number;
}

/** The first rule that matches decides. */
export interface Rule {
	/** A name, `.example.org` for each name under it, or an address. */
	host?: string;
	port?: number;
	/** The name of a way, or `reject`. */
	via: string;
}

export interface UplinkOptions {
	rules?: () => readonly Rule[];
	/** The name of the one way to use, or null for all. The user's choice. */
	only?: () => string | null;
	log?: (line: string) => void;
}

export interface UplinkState {
	name: string;
	/** `ready`: no reply confirmed this way yet. `fails`: it did not answer; one connection tries it again later. */
	state: "ready" | "works" | "slow" | "fails";
	/** The usual time to open a connection, in ms; 0: not known. */
	openMs: number;
	/** Connections now, and bytes both ways since the start. */
	open: number;
	bytes: number;
}

export interface Uplinks extends Transport {
	state(): UplinkState[];
	/** Called after a way changed its state. */
	onState: (() => void) | null;
}

/** The next way starts after this many usual times of the first, and not before `SOON_MS`. */
const PATIENCE = 3, SOON_MS = 400;
/** A way that failed is tried again after this time, then twice as long, up to the most. */
const AGAIN_MS = 10_000, AGAIN_MOST_MS = 5 * 60_000;
/** An open connection counts as this much more time to open, so that parallel ones spread over equal ways. */
const LOAD = 0.05;
/** Ways that open faster than this are equal. */
const FAST_MS = 20;

class Way {
	readonly uplink: Uplink;
	readonly channels = new Set<Channel>();
	/**
	 * The usual time to open one connection. A browser opens the WebSockets to
	 * one address one after the other, so with others in front it takes longer.
	 */
	openMs = 0;
	confirmed = false;
	opening = 0;
	bytes = 0;
	outUntil = 0;
	#wait = AGAIN_MS;

	constructor(uplink: Uplink) {
		this.uplink = uplink;
	}

	get out(): boolean { return this.outUntil > 0; }
	/** It is time for one connection to see whether it works again. */
	get due(): boolean { return this.out && Date.now() >= this.outUntil; }

	good(ms?: number): void {
		if (ms !== undefined) this.openMs = this.openMs ? this.openMs * 0.8 + ms * 0.2 : ms;
		this.outUntil = 0;
		this.#wait = AGAIN_MS;
	}
	/** Another way opened first, `ms` after this one started. */
	late(ms: number): void {
		this.openMs = this.openMs ? this.openMs * 0.8 + ms * 0.2 : ms * 2;
	}
	bad(): void {
		this.confirmed = false;
		this.outUntil = Date.now() + this.#wait;
		this.#wait = Math.min(this.#wait * 2, AGAIN_MOST_MS);
	}
	/** The time that the next connection takes. `usual`: the time of the best way, for one that is not known. */
	expected(usual: number): number {
		return Math.max(FAST_MS, this.openMs || usual) * (1 + this.opening);
	}
	/** Less is better. */
	cost(usual: number): number {
		const { state } = this.uplink.transport.link;
		return (state === "down" || state === "closed" ? 1e6 : 0) + this.expected(usual) * (1 + this.channels.size * LOAD);
	}
}

/** One way that a connection was given to. */
interface Try {
	way: Way;
	channel: Channel;
	failed: boolean;
	settled?: boolean;
	/** It no longer opens: the time that it took, without those in front. */
	settle(): number;
}

const about = (rule: Rule, host: string): boolean => {
	const name = host.toLowerCase(), wanted = rule.host!.toLowerCase();
	return name === wanted || (wanted.startsWith(".") && (name.endsWith(wanted) || name === wanted.slice(1)));
};
const matches = (rule: Rule, target: Target): boolean =>
	(rule.port === undefined || rule.port === target.port) && (rule.host === undefined || about(rule, target.host));

export function uplinks(list: readonly Uplink[], options: UplinkOptions = {}): Uplinks {
	const ways = list.map((u) => new Way(u));
	let state: LinkState = "idle", shown = "";

	/** The ways for a target, the best first; an empty list: the rules reject it. */
	function order(target: Target): Way[] {
		const only = options.only?.() ?? null, via = options.rules?.().find((r) => matches(r, target))?.via;
		const usable = ways.filter((w) => target.proto === "tcp" || w.uplink.transport.udp);
		const named = only ?? via;
		// A named way is the user's word: no other one takes its place.
		if (named) return usable.filter((w) => w.uplink.name === named);
		const tier = (w: Way) => w.uplink.tier ?? 0, known = usable.map((w) => w.openMs).filter(Boolean), usual = known.length ? Math.min(...known) : FAST_MS;
		const sorted = usable.sort((a, b) => Number(a.out) - Number(b.out) || tier(a) - tier(b) || a.cost(usual) - b.cost(usual));
		// One connection looks whether a way that was out works again. The best one starts beside it soon.
		const due = sorted.findIndex((w, i) => i > 0 && w.due && tier(w) <= tier(sorted[0]!));
		if (due > 0) {
			const [way] = sorted.splice(due, 1);
			way!.outUntil = Date.now() + AGAIN_MS;
			sorted.unshift(way!);
		}
		return sorted;
	}

	function changed(): void {
		const states = ways.map((w) => w.uplink.transport.link.state);
		const next = states.includes("up") ? "up" : states.includes("connecting") ? "connecting" : states.includes("down") ? "down" : "idle";
		if (state !== "closed" && next !== state) {
			state = next;
			self.onLink?.(self.link);
		}
		const now = JSON.stringify(self.state().map((s) => [s.name, s.state]));
		if (now === shown) return;
		if (shown) for (const s of self.state()) options.log?.(`[net] way ${s.name}: ${s.state}, ${s.openMs} ms to open`);
		shown = now;
		self.onState?.();
	}
	for (const way of ways) way.uplink.transport.onLink = (link) => {
		if (link.state !== "up") way.confirmed = false;
		changed();
	};

	function open(target: Target, credit: number, events: ChannelEvents): Channel {
		const queue = order(target), tried: Try[] = [], early: Uint8Array[] = [];
		let winner: Channel | null = null, over = false, ended = false, running = 0, last: NetError | null = null, granted = credit;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const lose = (error: NetError) => {
			if (over) return;
			over = true;
			clearTimeout(timer);
			events.closed(error);
		};
		const start = () => {
			clearTimeout(timer);
			if (state === "closed") return lose(new NetError("ECONNRESET", "the network is closed", "closed"));
			const way = queue.shift();
			if (!way) {
				if (!running) lose(last ?? new NetError("EACCES", `no way out for ${target.host}:${target.port}`, "no-way"));
				return;
			}
			// Those in front take their time first: the rest is this one's own.
			const began = performance.now(), share = 1 + way.opening, expected = way.expected(FAST_MS);
			running++;
			way.opening++;
			let open = false;
			const mine: Try = {
				way, failed: false, channel: null as unknown as Channel,
				settle: () => {
					if (mine.settled) return 0;
					mine.settled = true;
					way.opening--;
					return (performance.now() - began) / share;
				},
			};
			const channel: Channel = way.uplink.transport.open(target, granted, {
				opened() {
					open = true;
					const took = mine.settle();
					if (winner || over) return channel.reset();
					if (state === "closed") {
						channel.reset();
						return lose(new NetError("ECONNRESET", "the network is closed", "closed"));
					}
					// The first datagram has no answer yet, so it says nothing about the way.
					if (target.proto === "tcp") way.good(took);
					winner = channel;
					clearTimeout(timer);
					for (const other of tried) {
						if (other.channel === channel) continue;
						if (!other.failed && !other.settled) other.way.late(other.settle());
						other.channel.reset();
					}
					way.channels.add(channel);
					changed();
					for (const bytes of early.splice(0)) channel.send(bytes);
					if (ended) channel.end();
					if (!over) events.opened();
				},
				data(bytes) {
					if (winner !== channel || over) return;
					// A relay can accept the socket before it reaches the target.
					if (bytes.length && (!way.confirmed || way.out)) {
						way.confirmed = true;
						way.good();
						changed();
					}
					way.bytes += bytes.length;
					events.data(bytes);
				},
				sent(count) {
					way.bytes += count;
					if (winner === channel && !over) events.sent(count);
				},
				ended() { if (winner === channel && !over) events.ended(); },
				closed(error) {
					if (mine.failed) return;
					mine.failed = true;
					mine.settle();
					running--;
					way.channels.delete(channel);
					if (winner === channel) {
						// An open socket can still be waiting for its first reply.
						if (error) way.confirmed = false;
						if (!over) events.closed(error);
						over = true;
						return changed();
					}
					if (winner || over || open) return;
					last = error ?? last;
					// A target that refuses says nothing about the way, unless another way reaches it.
					if (error?.code !== "ECONNREFUSED") way.bad();
					changed();
					start();
				},
			});
			mine.channel = channel;
			tried.push(mine);
			const patience = way.out ? SOON_MS : Math.max(SOON_MS, expected * PATIENCE);
			// While the page opens many sockets, each way waits: a second one would only make it longer.
			const later = () => { if (canOpen()) start(); else timer = setTimeout(later, patience); };
			if (queue.length) timer = setTimeout(later, patience);
		};
		// The rule of the interface: no event before this returns.
		queueMicrotask(() => { if (!over) start(); });

		return {
			send(bytes) {
				if (winner) winner.send(bytes);
				else if (!over) early.push(bytes);
			},
			credit(count) {
				granted += count;
				for (const channel of winner ? [winner] : tried.map((t) => t.channel)) channel.credit(count);
			},
			end() {
				ended = true;
				winner?.end();
			},
			reset() {
				over = true;
				clearTimeout(timer);
				for (const { way, channel, settle } of tried) {
					settle();
					way.channels.delete(channel);
					channel.reset();
				}
			},
		};
	}

	const self: Uplinks = {
		get link(): Link {
			const used = ways.filter((w) => w.uplink.transport.link.state === "up").sort((a, b) => a.cost(0) - b.cost(0))[0];
			return { state, rttMs: used?.uplink.transport.link.rttMs ?? 0 };
		},
		onLink: null,
		onState: null,
		get udp() { return ways.some((w) => w.uplink.transport.udp); },
		headroom: 0,
		get bounded() { return ways.every((w) => w.uplink.transport.bounded); },
		open,
		async resolve(name, family): Promise<Answer> {
			let last: unknown;
			for (const way of order({ proto: "tcp", host: name, port: 53 })) {
				try {
					return await way.uplink.transport.resolve(name, family);
				} catch (error) {
					if ((error as NetError).code === "ENOTFOUND") throw error;
					last = error;
				}
			}
			throw last ?? new NetError("EAGAIN", "no way out resolves names", "no-way");
		},
		named: (name) => options.rules?.().some((r) => r.host !== undefined && about(r, name)) ?? false,
		wake() {
			// After sleep the PC can be on another network.
			if (ways.some(w => w.confirmed)) {
				for (const way of ways) way.confirmed = false;
				changed();
			}
			for (const way of ways) way.uplink.transport.wake?.();
		},
		close() {
			state = "closed";
			for (const way of ways) way.uplink.transport.close();
		},
		state: () => ways.map((w) => {
			const { name, transport } = w.uplink, down = transport.link.state === "down" || transport.link.state === "closed";
			const kind = w.out || down ? "fails" : !w.confirmed ? "ready" : w.openMs > 1500 ? "slow" : "works";
			return { name, state: kind, openMs: Math.round(w.openMs), open: w.channels.size, bytes: w.bytes };
		}),
	};
	return self;
}

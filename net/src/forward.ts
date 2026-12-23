// SPDX-License-Identifier: 0BSD
// A transport over the forward road of a relay of PodUtils, as it is today
// (podcrates, docs/wire.md, section 2): one WebSocket for each connection,
// binary frames, the target in the path and the token in the query. While
// the guest does not read, WebSocketStream stops the relay, and the relay
// stops the target.
//
// Limits of the road that stay: the target does not hear the end of one
// side while the other goes on, no UDP, no IPv6. The relay ends a connection
// with no payload for 180 s, because an open one costs its owner money. This
// module sends nothing to prevent that: the guest gets a normal end, and its
// program opens a new connection when it needs one. Chromium opens one
// WebSocket at a time to one address, so a page gets about 20 new
// connections in a second.

import { NetError, type Channel, type ChannelEvents, type Link, type LinkState, type Target, type Transport } from "./transport.ts";

interface Pair {
	readable: ReadableStream<ArrayBuffer | string>;
	writable: WritableStream<BufferSource>;
}
interface SocketStream {
	opened: Promise<Pair>;
	closed: Promise<{ closeCode?: number; reason?: string }>;
	close(info?: { closeCode?: number; reason?: string }): void;
}
type SocketStreamClass = new (url: string, options?: { signal?: AbortSignal }) => SocketStream;

export interface ForwardOptions {
	/** The hosts of the pool for a port, the best one first. */
	hosts: (port: number) => readonly string[];
	/** A token of the road. `refused`: no host took the last one. */
	token: (refused: boolean) => Promise<string>;
	/** Real addresses, for example `doh()`. */
	resolve: Transport["resolve"];
	log?: (line: string) => void;
}

/** Sockets that open at the same time: Chromium holds back more than about 12. */
const OPENING = 10;
/** One opening: the relay dials the target in it, 10 s at most. */
const OPEN_MS = 12_000;
/** A connection waits this long for a relay that answers. */
const WAIT_MS = 20_000;
/** A host that failed is tried last for this time. */
const AVOID_MS = 30_000;
/** The largest frame that each host takes is 256 KiB. */
const FRAME = 64 * 1024;
/** The guest ended its side: close when the target says nothing for this long. */
const LINGER_MS = 15_000;
/**
 * The relay ends a connection whose page reads nothing for 60 s. A program
 * that pauses in a download (a package that unpacks) gets a few minutes: the
 * page takes one message in each period, this many times.
 */
const TRICKLE_MS = 40_000, TRICKLES = 6;
/** The first bytes of the guest are kept until the target answers, for another relay. */
const REPLAY = 64 * 1024;
/** A relay that did not reach a target is not asked for it again for this time. */
const MISS_MS = 10 * 60_000, TRIES = 3;
const RETRY_FIRST_MS = 250, RETRY_MOST_MS = 4000;
/** The target of a probe, which the relay never dials, and how long its answer holds. */
const PROBE = "example.com/443", PROBE_KEPT_MS = 2000;

/** Whether this browser can use the road with a bounded memory. */
export const canForward = (): boolean => "WebSocketStream" in globalThis;

class Stream implements Channel {
	readonly target: Target;
	readonly deadline = Date.now() + WAIT_MS;
	/** The relays that did not reach the target. */
	readonly tried = new Set<string>();
	readonly #events: ChannelEvents;
	readonly #gone: (stream: Stream) => void;
	#socket: SocketStream | null = null;
	#writer: WritableStreamDefaultWriter<BufferSource> | null = null;
	#early: Uint8Array[] = [];
	#held: Uint8Array[] = [];
	#room: number;
	#more: (() => void) | null = null;
	#ended = false;
	/** What the guest sent before the first answer; null once it cannot be sent again. */
	#replay: Uint8Array[] | null = [];
	#replayBytes = 0;
	/** Bytes that this socket took, and bytes that the guest's side knows of. */
	#took = 0;
	#told = 0;
	#linger: ReturnType<typeof setTimeout> | undefined;
	over = false;

	constructor(target: Target, room: number, events: ChannelEvents, gone: (stream: Stream) => void) {
		this.target = target;
		this.#room = room;
		this.#events = events;
		this.#gone = gone;
	}

	/** A relay took the connection. `missed`: it did not reach the target after all. */
	start(socket: SocketStream, pair: Pair, missed: () => void): void {
		const again = this.#socket !== null;
		this.#socket = socket;
		this.#took = 0;
		this.#writer = pair.writable.getWriter();
		this.#writer.closed.catch(() => {});
		if (!again) this.#events.opened();
		for (const bytes of again ? this.#replay! : []) this.#put(bytes);
		for (const bytes of this.#early.splice(0)) this.#write(bytes);
		if (this.#ended) this.#wait();
		void this.#read(pair.readable.getReader(), socket, missed);
	}

	async #read(reader: ReadableStreamDefaultReader<ArrayBuffer | string>, socket: SocketStream, missed: () => void): Promise<void> {
		let lost = "", heard = false, trickles = 0;
		try {
			while (!this.over) {
				if (this.#room > 0) trickles = 0;
				else if (!await this.#credit(trickles++ < TRICKLES)) continue;
				const { value, done } = await reader.read();
				if (done || this.over) break;
				// An empty frame keeps the way open, and carries nothing.
				if (typeof value === "string" || !value.byteLength) continue;
				heard = true;
				this.#replay = null;
				this.#held.push(new Uint8Array(value));
				this.#give();
				if (this.#ended) this.#wait();
			}
			const { closeCode = 1005, reason = "" } = await socket.closed;
			// "target closed before sending anything" (1011) is an end of the target too,
			// and an idle connection ends as a server ends it.
			const good = closeCode === 1000 || /^(target closed|idle timeout)/.test(reason);
			if (!good) lost = `the relay ended the connection: ${closeCode} ${reason}`;
			// The contract of the road: 1011 before the first byte is a fault of this relay.
			if (!good && closeCode === 1011 && !heard && this.#replay && !this.over) {
				this.#writer = null;
				return missed();
			}
		} catch {
			lost = "the connection to the relay is lost";
		}
		if (this.over) return;
		if (lost) return this.fail(new NetError("ECONNRESET", lost));
		// The end comes after the bytes that wait for credit.
		while (this.#held.length && !this.over) await new Promise<void>((resolve) => { this.#more = resolve; });
		if (this.over) return;
		this.#leave();
		this.#events.ended();
		this.#events.closed(null);
	}

	/** True when there is credit; with `trickle`, also when the relay would soon give up this page. */
	#credit(trickle: boolean): Promise<boolean> {
		return new Promise((resolve) => {
			const timer = trickle ? setTimeout(() => resolve(true), TRICKLE_MS) : undefined;
			this.#more = () => {
				clearTimeout(timer);
				resolve(this.#room > 0 || this.over);
			};
		});
	}

	#give(): void {
		while (this.#held.length && this.#room > 0 && !this.over) {
			const bytes = this.#held[0]!, now = bytes.subarray(0, this.#room);
			if (now.length < bytes.length) this.#held[0] = bytes.subarray(now.length);
			else this.#held.shift();
			this.#room -= now.length;
			this.#events.data(now);
		}
	}

	#write(bytes: Uint8Array): void {
		if (this.#replay) {
			this.#replay.push(bytes);
			this.#replayBytes += bytes.length;
			if (this.#replayBytes > REPLAY) this.#replay = null;
		}
		this.#put(bytes);
	}

	#put(bytes: Uint8Array): void {
		for (let at = 0; at < bytes.length; at += FRAME) {
			const part = bytes.subarray(at, at + FRAME) as Uint8Array<ArrayBuffer>;
			const writer = this.#writer!;
			writer.write(part).then(() => {
				if (this.over || writer !== this.#writer) return;
				this.#took += part.length;
				if (this.#took <= this.#told) return;
				const more = this.#took - this.#told;
				this.#told = this.#took;
				this.#events.sent(more);
			}, () => {});
		}
	}

	send(bytes: Uint8Array): void {
		if (this.over) return;
		if (this.#writer) this.#write(bytes);
		else this.#early.push(bytes);
	}

	credit(count: number): void {
		this.#room += count;
		this.#give();
		if (this.#room <= 0) return;
		this.#more?.();
		this.#more = null;
	}

	end(): void {
		this.#ended = true;
		if (this.#writer) this.#wait();
	}

	/** The road has no sign for the end of the guest's side but its Close, which also ends the answer. */
	#wait(): void {
		clearTimeout(this.#linger);
		this.#linger = setTimeout(() => {
			if (this.over || this.#held.length) return;
			this.#leave();
			this.#socket?.close({ closeCode: 1000 });
			this.#events.ended();
			this.#events.closed(null);
		}, LINGER_MS);
	}

	#leave(): void {
		this.over = true;
		this.#held = [];
		this.#early = [];
		clearTimeout(this.#linger);
		this.#more?.();
		this.#gone(this);
	}

	fail(error: NetError): void {
		if (this.over) return;
		this.#leave();
		this.#socket?.close();
		this.#events.closed(error);
	}

	reset(): void {
		if (this.over) return;
		this.#leave();
		this.#socket?.close();
	}
}

export function forward(options: ForwardOptions): Transport {
	const Socket = (globalThis as unknown as { WebSocketStream: SocketStreamClass }).WebSocketStream;
	const live = new Set<Stream>(), queue: Stream[] = [], avoid = new Map<string, number>(), missed = new Map<string, number>();
	let state: LinkState = "idle", opening = 0, rttMs = 0, refused = false;
	let probing: { host: string; at: number; alive: Promise<boolean> } | null = null;

	function say(next: LinkState): void {
		if (state === next || state === "closed") return;
		state = next;
		transport.onLink?.(transport.link);
	}

	/** The best host for the target that did not fail just now, else the one whose failure ends first. */
	function pick(stream: Stream): string {
		const now = Date.now(), { target, tried } = stream;
		const late = (h: string) => (tried.has(h) ? 1e12 : 0) + Math.max(0, (avoid.get(h) ?? 0) - now, (missed.get(`${h} ${target.host}`) ?? 0) - now);
		return [...options.hosts(target.port)].sort((a, b) => late(a) - late(b))[0] ?? "";
	}

	const free = (host: string, stream: Stream) => !stream.tried.has(host) && (avoid.get(host) ?? 0) < Date.now();

	/** `host` works and does not reach the target: another one can have another way to it. */
	function miss(stream: Stream, host: string): void {
		if (missed.size > 1000) missed.clear();
		missed.set(`${host} ${stream.target.host}`, Date.now() + MISS_MS);
		stream.tried.add(host);
	}

	function next(): void {
		while (opening < OPENING && queue.length) {
			const stream = queue.shift()!;
			if (stream.over) continue;
			opening++;
			void open(stream).finally(() => {
				opening--;
				next();
			});
		}
	}

	async function connect(host: string, target: string, query = ""): Promise<{ socket: SocketStream; pair: Pair }> {
		const token = await options.token(refused), abort = new AbortController();
		refused = false;
		const socket = new Socket(`wss://${host}/connect/${target}?token=${encodeURIComponent(token)}${query}`, { signal: abort.signal });
		socket.closed.catch(() => {});
		const timer = setTimeout(() => abort.abort(), OPEN_MS);
		try {
			return { socket, pair: await socket.opened };
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * A page does not learn why a WebSocket was refused: a relay that is away,
	 * a token that ended and a target that does not answer look the same. With
	 * `dial=lazy` the relay checks the token and dials nothing.
	 */
	function alive(host: string): Promise<boolean> {
		if (probing?.host === host && Date.now() - probing.at < PROBE_KEPT_MS) return probing.alive;
		const alive = connect(host, PROBE, "&dial=lazy").then(({ socket }) => {
			socket.close();
			return true;
		}, () => false);
		probing = { host, at: Date.now(), alive };
		return alive;
	}

	async function open(stream: Stream): Promise<void> {
		if (state === "idle") say("connecting");
		// The hosts can come with the first token.
		await options.token(false).catch(() => {});
		const { host: name, port } = stream.target;
		let wait = RETRY_FIRST_MS;
		while (!stream.over) {
			const host = pick(stream), start = performance.now();
			// A relay that works did not reach the target, and no other one is left.
			if (stream.tried.size >= TRIES || (stream.tried.size && !free(host, stream))) {
				return stream.fail(new NetError("ECONNREFUSED", `no relay reaches ${name}:${port}`));
			}
			try {
				const { socket, pair } = await connect(host, `${encodeURIComponent(name)}/${port}`);
				rttMs = performance.now() - start;
				say("up");
				if (stream.over) return socket.close();
				return stream.start(socket, pair, () => {
					miss(stream, host);
					queue.unshift(stream);
					next();
				});
			} catch { /* The probe tells why. */ }
			if (state === "closed" || stream.over) return;
			if (await alive(host)) {
				say("up");
				miss(stream, host);
				continue;
			}
			avoid.set(host, Date.now() + AVOID_MS);
			if (stream.tried.size || options.hosts(port).some((h) => free(h, stream))) continue;
			// No host takes this page: the network is away, or the token is bad.
			refused = true;
			say("down");
			if (Date.now() > stream.deadline) return stream.fail(new NetError("EHOSTUNREACH", "no relay answers"));
			await new Promise((resolve) => setTimeout(resolve, wait));
			wait = Math.min(wait * 2, RETRY_MOST_MS);
			avoid.clear();
		}
	}

	const transport: Transport = {
		get link(): Link { return { state, rttMs }; },
		onLink: null,
		udp: false,
		headroom: 0,
		bounded: true,
		open(target, credit, events) {
			const stream = new Stream(target, credit, events, (s) => live.delete(s));
			live.add(stream);
			queue.push(stream);
			// The rule of the interface: no event before this returns.
			queueMicrotask(next);
			return stream;
		},
		resolve: options.resolve,
		close() {
			say("closed");
			for (const stream of [...live]) stream.fail(new NetError("ECONNRESET", "the network is closed"));
		},
	};
	return transport;
}

// SPDX-License-Identifier: 0BSD
// A transport over the forward road of a relay of PodUtils, as it is today
// (podcrates, docs/wire.md, section 2): one WebSocket for each connection,
// binary frames, the target in the path and the token in the query. While
// the guest does not read, WebSocketStream stops the relay, and the relay
// stops the target.
//
// Limits of the road that stay: no UDP, no IPv6, and with a relay that does
// not take `?end=frame` the target does not hear the end of one side. The relay ends a connection
// with no payload for 180 s, because an open one costs its owner money. This
// module sends nothing to prevent that: the guest gets a normal end, and its
// program opens a new connection when it needs one. Chromium opens one
// WebSocket at a time to one address, so a page gets about 20 new
// connections in a second. The relay also ends a connection whose guest reads
// nothing for a minute or more in the middle of a download.

import { Deadline, delay } from "./deadline.ts";
import { END, closeError, endOf, takesEnd } from "./forward-wire.ts";
import { opening } from "./gate.ts";
export { endOf } from "./forward-wire.ts";
import { NetError, type Channel, type ChannelEvents, type Link, type LinkState, type Target, type Transport } from "./transport.ts";

/**
 * The version of the contract of the road that this client is written for, as
 * podrelay gives it in /health. Its text is /llms-full.txt of each relay, and
 * docs/wire.md (section 2) of podcrates. test/relay.test.ts runs against the
 * relay of the release that inputs.lock.json pins.
 */
export const CONTRACT = "2026-12-08-r8";

interface Pair {
	readable: ReadableStream<ArrayBuffer | string>;
	writable: WritableStream<BufferSource | string>;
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
	/** A token of the road. `refused`: one that no host took. */
	token: (refused: string | null) => Promise<string>;
	/** Real addresses, for example `doh()`. */
	resolve: Transport["resolve"];
	log?: (line: string) => void;
}

/** One opening: the relay dials the target in it, 10 s at most. */
const OPEN_MS = 12_000;
/** A connection waits this long for a relay that answers. */
const WAIT_MS = 20_000;
/** A host that failed is tried last for this time. */
const AVOID_MS = 30_000;
/** The largest frame that each host takes is 256 KiB. */
const FRAME = 64 * 1024;
/**
 * The guest ended its side, and the target cannot know: the page closes when it
 * says nothing for 15 s, or for 2 minutes after a part of an answer. The bytes
 * that the browser holds still go out then. But nobody knows whether the target
 * took all, so the guest gets a reset and no good end.
 */
const LINGER_MS = 15_000, ANSWER_MS = 120_000;
/** A relay that did not reach a target is not asked for it again for this time. */
const MISS_MS = 10 * 60_000, TRIES = 3;
const RETRY_FIRST_MS = 250, RETRY_MOST_MS = 4000;
/** The target of a probe, which the relay never dials, and how long its answer holds. */
const PROBE = "example.com/443", PROBE_KEPT_MS = 2000;

/** Whether this browser can use the road with a bounded memory. */
export const canForward = (): boolean => "WebSocketStream" in globalThis;

class Stream implements Channel {
	readonly target: Target;
	readonly stop = new AbortController();
	#late: ReturnType<typeof setTimeout> | undefined;
	/** The time that its opening took so far, without that in the queue of the page. */
	#spent = 0;
	#since = Date.now();
	#queued = false;
	/** Bytes of the guest that the socket did not take yet. */
	#unsent = 0;
	/** The relays that did not reach the target. */
	readonly tried = new Set<string>();
	readonly #events: ChannelEvents;
	readonly #gone: (stream: Stream) => void;
	#socket: SocketStream | null = null;
	#writer: WritableStreamDefaultWriter<BufferSource | string> | null = null;
	#early: Uint8Array[] = [];
	#held: Uint8Array[] = [];
	#room: number;
	#more: (() => void) | null = null;
	#ended = false;
	/** The relay is gone, and bytes in front of that still wait for the guest. */
	#lost: NetError | null = null;
	/** The relay takes the end of one side, and it went out. */
	#takesEnd = false;
	#endSent = false;
	#endPending = false;
	/** The target spoke after the last byte of the guest. */
	#answers = false;
	/** A byte of the guest went to a relay, so the target can have it. */
	#handed = false;
	#linger: ReturnType<typeof setTimeout> | undefined;
	// The relay normally closes at 180 s. A lost Close or a stuck writer still needs an end.
	readonly #idle = new Deadline(240_000, () => this.fail(new NetError("ECONNRESET", "the relay stopped making progress", "relay-lost")));
	over = false;

	constructor(target: Target, room: number, events: ChannelEvents, gone: (stream: Stream) => void) {
		this.target = target;
		this.#room = room;
		this.#events = events;
		this.#gone = gone;
	}

	/** It waits in the queue of the page from now on, or no longer. */
	queue(on: boolean): void {
		if (!this.#queued) this.#spent += Date.now() - this.#since;
		this.#since = Date.now();
		this.#queued = on;
	}

	/** An opening starts now: `wait` with the whole time. */
	begin(last: () => number): void {
		this.#spent = 0;
		this.#since = Date.now();
		this.#queued = false;
		this.#idle.clear();
		clearTimeout(this.#linger);
		this.wait(last);
	}

	/** Fail when no relay takes the connection in time. In the queue it waits while a relay answers others: `last` is the time of the last answer. */
	wait(last: () => number): void {
		clearTimeout(this.#late);
		if (this.over) return;
		const end = this.#since + WAIT_MS - this.#spent, left = (this.#queued ? Math.max(end, last() + OPEN_MS) : end) - Date.now();
		if (left <= 0) {
			this.fail(this.tried.size ? new NetError("ETIMEDOUT", `no relay reached ${this.target.host} in time`, "target-unreached")
				: new NetError("EHOSTUNREACH", "no relay answers", "relay-away"));
		}
		else this.#late = setTimeout(() => this.wait(last), left);
	}

	wake(last: () => number): void {
		if (this.#late !== undefined) this.wait(last);
		else this.#idle.check();
	}

	/** A relay took the connection. `missed`: it did not reach the target after all; `again`: ask another one. */
	start(socket: SocketStream, pair: Pair, missed: (again: boolean) => void): void {
		clearTimeout(this.#late);
		this.#late = undefined;
		const again = this.#socket !== null;
		this.#takesEnd = this.#endSent = this.#endPending = false;
		this.#socket = socket;
		this.#idle.touch();
		this.#writer = pair.writable.getWriter();
		this.#writer.closed.catch(() => {});
		for (const bytes of this.#early.splice(0)) this.#write(bytes);
		if (this.#ended) this.#wait();
		if (!again) this.#events.opened();
		void this.#read(pair.readable.getReader(), socket, missed);
	}

	async #read(reader: ReadableStreamDefaultReader<ArrayBuffer | string>, socket: SocketStream, missed: (again: boolean) => void): Promise<void> {
		let lost: NetError | null = null, heard = false, closed = false, first = true;
		const seen = (error: NetError | null) => {
			closed = true;
			if (this.#socket !== socket || this.over) return;
			lost = error ?? (this.#unsent || this.#endPending ? new NetError("ECONNRESET", "the target closed with a write pending", "relay-lost") : null);
			if (heard || this.#handed) this.#lost = lost ?? new NetError("ECONNRESET", "the target is gone", "relay-lost");
			this.#more?.();
		};
		socket.closed.then(({ closeCode = 1005, reason = "" }) => seen(closeError(closeCode, reason, this.#ended)), () => {
			seen(new NetError("ECONNRESET", "the connection to the relay is lost", "relay-lost"));
			// A read that waits must end too, whatever the readable side says.
			reader.cancel().catch(() => {});
		});
		try {
			while (!this.over) {
				// After Close, look ahead one frame to see an end at exactly zero credit.
				while (!first && this.#room <= 0 && !this.over && (!closed || this.#held.length)) {
					if (closed && this.#held.length && lost && this.#unsent) return this.fail(lost);
					await new Promise<void>((resolve) => { this.#more = resolve; });
				}
				if (this.over) break;
				const { value, done } = await reader.read();
				if (done || this.over) break;
				const hello = first && typeof value === "string" && takesEnd(value);
				first = false;
				if (typeof value === "string") {
					if (hello) {
						this.#takesEnd = true;
						if (this.#ended) this.#wait();
					}
					continue;
				}
				// An empty frame keeps the way open, and carries nothing.
				if (!value.byteLength) continue;
				heard = true;
				if (closed && lost) this.#lost = lost;
				this.#held.push(new Uint8Array(value));
				// Before the guest gets the bytes: it can send its last ones in answer to them.
				this.#answers = true;
				this.#give();
				if (this.#ended) this.#wait();
			}
			const { closeCode = 1005, reason = "" } = await socket.closed;
			const end = endOf(closeCode, reason);
			// The relay can also say "opened" and lose the target a moment later. That
			// looks the same as an answer that got lost on its way back: the target can
			// have done what the guest asked. So only a target that got nothing is asked
			// again, and the next connection to it takes another relay.
			if (!heard && !this.over && (end === "lost" || end === "silent")) {
				missed(!this.#handed);
				if (!this.#handed) return void (this.#writer = null);
			}
			lost ??= closeError(closeCode, reason, this.#ended);
		} catch {
			lost = new NetError("ECONNRESET", "the connection to the relay is lost", "relay-lost");
		}
		if (this.over) return;
		// The end comes after the bytes that wait for credit. But a guest whose own bytes wait,
		// or that sends more, hears an error at once: it can be one that does not read.
		if (lost && this.#unsent) return this.fail(lost);
		this.#lost = lost;
		while (this.#held.length && !this.over) await new Promise<void>((resolve) => { this.#more = resolve; });
		if (this.over) return;
		if (lost) return this.fail(lost);
		// The target is gone, and it did not get each byte of the guest.
		if (this.#unsent || this.#endPending) return this.fail(new NetError("ECONNRESET", "the target closed before it took the last write", "relay-lost"));
		this.#leave();
		this.#events.ended();
		this.#events.closed(null);
	}

	#give(): void {
		while (this.#held.length && this.#room > 0 && !this.over) {
			const bytes = this.#held[0]!, now = bytes.subarray(0, this.#room);
			if (now.length < bytes.length) this.#held[0] = bytes.subarray(now.length);
			else this.#held.shift();
			this.#room -= now.length;
			this.#idle.touch();
			this.#events.data(now);
		}
	}

	#write(bytes: Uint8Array): void {
		this.#handed = true;
		this.#answers = false;
		for (let at = 0; at < bytes.length; at += FRAME) {
			const part = bytes.subarray(at, at + FRAME) as Uint8Array<ArrayBuffer>;
			const writer = this.#writer!;
			this.#unsent += part.length;
			writer.write(part).then(() => {
				this.#unsent -= part.length;
				if (this.over || writer !== this.#writer) return;
				this.#idle.touch();
				this.#events.sent(part.length);
				if (this.#ended) this.#wait();
			}, () => {
				// The read side can stay open after the writer fails.
				if (writer === this.#writer) this.fail(new NetError("ECONNRESET", "the relay rejected a write", "relay-lost"));
			});
		}
	}

	send(bytes: Uint8Array): void {
		if (this.over) return;
		if (this.#lost) return this.fail(this.#lost);
		if (this.#writer) this.#write(bytes);
		else this.#early.push(bytes);
	}

	credit(count: number): void {
		this.#room += count;
		this.#give();
		if (this.#ended && this.#writer) this.#wait();
		// Also when these bytes took all of it: the end can wait behind them.
		this.#more?.();
		this.#more = null;
	}

	end(): void {
		this.#ended = true;
		if (this.#writer) this.#wait();
	}

	/**
	 * The guest ended its side. A relay that takes the end frame tells the target.
	 * Else the road has no sign for it but its Close, which also ends the answer.
	 * The time starts when each byte of the guest is gone: a Close before that
	 * would cut an upload.
	 */
	#wait(): void {
		clearTimeout(this.#linger);
		if (this.over || this.#endSent) return;
		if (this.#takesEnd) {
			this.#endSent = this.#endPending = true;
			const writer = this.#writer!;
			// It goes behind each byte that the writer still has.
			return void writer.write(END).then(() => {
				if (writer === this.#writer) this.#endPending = false;
			}, () => {
				if (!this.over && writer === this.#writer) this.#socket?.close();
			});
		}
		if (this.#unsent) return;
		this.#linger = setTimeout(() => {
			// While the guest does not read, more of the answer can wait. credit() starts the time again.
			if (this.over || this.#unsent || this.#held.length || this.#room <= 0) return;
			// The page closes, and not the target: nobody knows whether it took all, or has more to say.
			this.fail(new NetError("ECONNRESET", "the road cannot tell the target that the guest ended", "no-half-close"));
		}, this.#answers ? ANSWER_MS : LINGER_MS);
	}

	#leave(): void {
		this.over = true;
		this.stop.abort();
		this.#held = [];
		this.#early = [];
		clearTimeout(this.#linger);
		clearTimeout(this.#late);
		this.#idle.clear();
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
	const live = new Set<Stream>(), avoid = new Map<string, number>(), missed = new Map<string, number>();
	const stop = new AbortController();
	/** When a relay last opened a socket. */
	let state: LinkState = "idle", rttMs = 0, lastUp = 0;
	let probing: { host: string; at: number; alive: Promise<{ works: boolean; token: string | null }> } | null = null;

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

	async function connect(host: string, target: string, query = "", stream?: Stream, took?: (token: string) => void): Promise<{ socket: SocketStream; pair: Pair }> {
		// An empty name would make the browser take the next part of the URL as the
		// host, and give the token to it.
		if (!host) throw new Error("no relay is known");
		// A token that does not come must not keep a place of the page.
		const token = await options.token(null);
		took?.(token);
		const signal = stream?.stop.signal ?? stop.signal;
		stream?.queue(true);
		return opening(() => {
			stream?.queue(false);
			return dial(host, target, token, query, signal);
		}, signal);
	}

	async function dial(host: string, target: string, token: string, query: string, signal: AbortSignal): Promise<{ socket: SocketStream; pair: Pair }> {
		signal.throwIfAborted();
		const abort = new AbortController(), start = performance.now();
		const socket = new Socket(`wss://${host}/connect/${target}?token=${encodeURIComponent(token)}&end=frame${query}`, { signal: abort.signal });
		socket.closed.catch(() => {});
		const cancel = () => abort.abort();
		signal.addEventListener("abort", cancel, { once: true });
		const timer = setTimeout(cancel, OPEN_MS);
		try {
			const pair = await socket.opened;
			rttMs = performance.now() - start;
			lastUp = Date.now();
			return { socket, pair };
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
		}
	}

	/**
	 * A page does not learn why a WebSocket was refused: a relay that is away,
	 * a token that ended and a target that does not answer look the same. With
	 * `dial=lazy` the relay checks the token and dials nothing.
	 */
	function alive(host: string): Promise<{ works: boolean; token: string | null }> {
		if (probing?.host === host && Date.now() - probing.at < PROBE_KEPT_MS) return probing.alive;
		let token: string | null = null;
		const alive = connect(host, PROBE, "&dial=lazy", undefined, (t) => { token = t; }).then(({ socket }) => {
			socket.close();
			return { works: true, token };
		}, () => ({ works: false, token }));
		probing = { host, at: Date.now(), alive };
		return alive;
	}

	async function open(stream: Stream): Promise<void> {
		if (stream.over) return;
		if (state === "idle") say("connecting");
		stream.begin(() => lastUp);
		// The hosts can come with the first token.
		await options.token(null).catch(() => {});
		const { host: name, port } = stream.target;
		let wait = RETRY_FIRST_MS;
		while (!stream.over) {
			const host = pick(stream);
			// A relay that works did not reach the target, and no other one is left.
			if (stream.tried.size >= TRIES || (stream.tried.size && !free(host, stream))) {
				return stream.fail(new NetError("ECONNREFUSED", `no relay reaches ${name}:${port}`, "target-unreached"));
			}
			try {
				const { socket, pair } = await connect(host, `${encodeURIComponent(name)}/${port}`, "", stream);
				say("up");
				if (stream.over) return socket.close();
				return stream.start(socket, pair, (again) => {
					miss(stream, host);
					if (again) void open(stream);
				});
			} catch { /* The probe tells why. */ }
			if (state === "closed" || stream.over) return;
			// The probe can wait in the queue too.
			stream.queue(true);
			const probe = await alive(host);
			stream.queue(false);
			if (stream.over) return;
			if (probe.works) {
				say("up");
				miss(stream, host);
				continue;
			}
			avoid.set(host, Date.now() + AVOID_MS);
			if (stream.tried.size || options.hosts(port).some((h) => free(h, stream))) continue;
			// No host takes this page: the network is away, or the token is bad.
			say("down");
			await options.token(probe.token).catch(() => {});
			await delay(wait, stream.stop.signal);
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
			if (state === "closed") {
				queueMicrotask(() => stream.fail(new NetError("ECONNRESET", "the network is closed", "closed")));
				return stream;
			}
			// The rule of the interface: no event before this returns.
			queueMicrotask(() => void open(stream));
			return stream;
		},
		resolve: options.resolve,
		wake() { for (const stream of live) stream.wake(() => lastUp); },
		close() {
			say("closed");
			stop.abort();
			for (const stream of [...live]) stream.fail(new NetError("ECONNRESET", "the network is closed", "closed"));
		},
	};
	return transport;
}

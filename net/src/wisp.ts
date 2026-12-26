// SPDX-License-Identifier: 0BSD
// A transport over unkernel's own Wisp client, which stays as it is. Wisp
// has no flow control from the server to the page, so one slow reader fills
// the heap. Here the client gets a socket that can stop (paced-socket.ts),
// and the connections of the guest spread over several sockets ("lanes"), so
// that a reader that stops holds up as few others as possible.
//
// Limits of Wisp that stay: a lost socket ends its connections, the end of
// one side does not reach the server, and a refused connection shows as a
// reset.

import { datagrams, fromBackend } from "./from-backend.ts";
import { canPace, PacedSocket } from "./paced-socket.ts";
import { ReadDeadline } from "./read-deadline.ts";
import { NetError, type Channel, type ChannelEvents, type Link, type LinkState, type Target, type Transport } from "./transport.ts";
import type { NetBackend, NetConnection } from "./unkernel.ts";

export interface WispOptions {
	/** `wispBackend` of unkernel, called with `servers` for each lane. */
	client: (servers: string | readonly string[]) => NetBackend;
	servers: string | readonly string[];
	/** Real addresses, for example `doh()`. */
	resolve: Transport["resolve"];
	/** The most sockets at the same time, without those that a stopped reader holds up. */
	lanes?: number;
	log?: (line: string) => void;
}

/** The most sockets with those that a stopped reader holds up. */
const LANES_ALL = 64;
/**
 * Sockets that open at the same time. Chromium holds a new WebSocket back while
 * others are not open yet: 12 at once take 0.1 s, 16 take 2 s, 20 take 4 s.
 */
const OPENING = 6;
/** A connection waits this long for a socket before it fails. */
const OPEN_WAIT_MS = 15_000;
const RETRY_FIRST_MS = 250, RETRY_MOST_MS = 4000;
/** A reader that stopped may hold up its neighbours this long. */
const HOLD_MS = 15_000;
/** The guest ended its side, and the server does not know: wait this long for its bytes. */
const LINGER_MS = 120_000;
const PROBE_MS = 8000;
/** A socket that is not open after this time closes, and its connections try the next one. */
const SOCKET_MS = 10_000;
const IDLE_MS = 60_000;
/** The client connects to it to see whether the server is there. The name never exists (RFC 6761). */
const PROBE = { host: "probe.invalid", port: 9 };

const quiet = { onConnect() {}, onData() {}, onEnd() {}, onDrain() {}, onClose() {} };

/** Run `run` with another WebSocket class. The client makes its sockets within the call. */
function withSocket<T>(socket: unknown, run: () => T): T {
	const scope = globalThis as { WebSocket: unknown }, real = scope.WebSocket;
	scope.WebSocket = socket;
	try {
		return run();
	} finally {
		scope.WebSocket = real;
	}
}

class Lane {
	readonly backend: NetBackend;
	readonly streams = new Set<Stream>();
	readonly #sockets: PacedSocket[] = [];
	/** The readers that stopped, and since when. */
	readonly #stopped = new Map<Stream, number>();
	readonly #log: (line: string) => void;
	#hold: ReturnType<typeof setTimeout> | undefined;
	#doubt = false;
	/** Sockets for datagrams on this lane. */
	datagrams = 0;
	readonly ready: Promise<void>;
	up = false;
	dead = false;
	idleSince = Date.now();

	constructor(options: WispOptions, changed: (lane: Lane) => void) {
		this.#log = options.log ?? (() => {});
		this.backend = options.client(options.servers);
		const sockets = this.#sockets;
		let live = 0;
		let ready!: () => void, never!: (error: NetError) => void;
		this.ready = new Promise((resolve, reject) => [ready, never] = [resolve, reject]);
		this.ready.catch(() => {});
		const late = setTimeout(() => { for (const s of sockets) s.close(); }, SOCKET_MS);
		const watch = {
			opened: () => {
				clearTimeout(late);
				this.up = true;
				ready();
				changed(this);
			},
			closed: () => {
				if (--live) return;
				this.dead = true;
				never(new NetError("EHOSTUNREACH", "no Wisp server answers", "relay-away"));
				clearTimeout(late);
				clearTimeout(this.#hold);
				changed(this);
			},
		};
		const Socket = class extends PacedSocket {
			constructor(url: string) {
				super(url, watch);
				live++;
				sockets.push(this);
			}
		};
		this.connect = (target, events) => withSocket(Socket, () => this.backend.connect(target, events));
		// A connection that is dropped at once: the client opens its socket and sends nothing on it.
		this.connect({ host: "0.0.0.0", port: 0 }, quiet).destroy();
	}

	readonly connect: NetBackend["connect"];

	/** Someone else than the readers that stopped is on this lane. */
	get others(): boolean { return this.streams.size + this.datagrams > this.#stopped.size; }
	/** A reader that stopped holds up this lane. */
	get stopped(): boolean { return this.#stopped.size > 0; }

	/** `stream` used its credit: stop the whole lane. */
	stop(stream: Stream): void {
		if (!this.#stopped.has(stream)) this.#stopped.set(stream, Date.now());
		for (const s of this.#sockets) s.pause();
		this.watch();
	}

	go(stream: Stream): void {
		if (!this.#stopped.delete(stream) || this.#stopped.size) return;
		clearTimeout(this.#hold);
		this.#hold = undefined;
		for (const s of this.#sockets) s.resume();
		if (this.#doubt) this.probe();
	}

	/** While others share the lane with a stopped reader, wait for the end of its time. */
	watch(): void {
		if (this.#hold || this.dead || !this.#stopped.size || !this.others) return;
		const left = Math.min(...this.#stopped.values()) + HOLD_MS - Date.now();
		this.#hold = setTimeout(() => this.#release(), Math.max(0, left));
	}

	/** End the readers that stopped too long ago, if they still hold up others. */
	#release(): void {
		this.#hold = undefined;
		if (this.others) {
			for (const [stream, since] of [...this.#stopped]) {
				if (Date.now() - since < HOLD_MS) continue;
				this.#log(`[net] ${stream.name}: the guest did not read for ${HOLD_MS / 1000} s and held up other connections; it ends`);
				stream.fail(new NetError("ECONNRESET", "the guest reads too slowly for a shared Wisp socket", "slow-reader"));
			}
		}
		this.watch();
	}

	/** Ask for an answer of the server; without one the socket is dead. */
	probe(): void {
		// A lane that does not read cannot hear the answer.
		this.#doubt = this.stopped;
		if (this.stopped || this.dead) return;
		const timer = setTimeout(() => {
			this.#log("[net] a Wisp socket gives no answer; it closes");
			this.close();
		}, PROBE_MS);
		const answered = () => clearTimeout(timer);
		this.connect(PROBE, { ...quiet, onEnd: answered, onClose: answered });
	}

	close(): void {
		clearTimeout(this.#hold);
		this.backend.close?.();
	}
}

class Stream implements Channel {
	readonly target: Target;
	readonly events: ChannelEvents;
	lane: Lane | null = null;
	readonly #late = setTimeout(() => this.fail(new NetError("EHOSTUNREACH", "no Wisp server answers", "relay-away")), OPEN_WAIT_MS);
	readonly #detach: (stream: Stream) => void;
	#conn: NetConnection | null = null;
	#open = false;
	#early: Uint8Array[] = [];
	#held: Uint8Array[] = [];
	#room: number;
	#drain?: ReadDeadline;
	#written = 0;
	#told = 0;
	#over = false;
	/** The server ended: tell it after the held bytes. */
	#last: { error: Error | null } | null = null;
	#linger: ReturnType<typeof setTimeout> | undefined;

	constructor(target: Target, room: number, events: ChannelEvents, detach: (stream: Stream) => void) {
		this.target = target;
		this.#room = room;
		this.events = events;
		this.#detach = detach;
	}

	get name(): string { return `${this.target.host}:${this.target.port}`; }
	/** It has no connection yet, so another lane can take it. */
	get waits(): boolean { return !this.#open && !this.#over; }

	attach(lane: Lane): void {
		this.lane = lane;
		lane.streams.add(this);
		const conn = lane.connect({ host: this.target.host, port: this.target.port }, {
			onConnect: () => {
				this.#open = true;
				clearTimeout(this.#late);
				for (const bytes of this.#early.splice(0)) conn.write(bytes);
				this.events.opened();
			},
			onData: (bytes) => {
				if (!bytes.length) return;
				this.#held.push(bytes);
				this.#give();
				if (this.#linger && !this.#over) this.end();
			},
			onEnd() {},
			onDrain: () => {
				const gone = this.#written - conn.buffered - this.#told;
				this.#told += gone;
				if (gone <= 0) return;
				this.events.sent(gone);
				if (this.#linger && !this.#over) this.end();
			},
			onClose: (error) => {
				// Without a connection, the socket failed: the transport tries another lane.
				if (this.#over || !this.#open || this.#conn !== conn) return;
				// As on the forward road: a writer hears an error at once, a reader after the bytes in front of it.
				if (error && conn.buffered) return this.#finish(error);
				this.#last = { error };
				// What is left waits for the guest alone.
				clearTimeout(this.#linger);
				this.#give();
			},
		});
		this.#conn = conn;
		lane.watch();
	}

	#give(): void {
		while (this.#held.length && this.#room > 0 && !this.#over) {
			const bytes = this.#held[0]!, now = bytes.subarray(0, this.#room);
			if (now.length < bytes.length) this.#held[0] = bytes.subarray(now.length);
			else this.#held.shift();
			this.#room -= now.length;
			this.events.data(now);
		}
		if (this.#over) return;
		if (this.#held.length) {
			this.#drain ??= new ReadDeadline(() => this.fail(this.#last?.error ?? new NetError("ECONNRESET", "the guest did not read the waiting data", "slow-reader")));
			this.lane?.stop(this);
		} else {
			this.lane?.go(this);
			if (this.#last) this.#finish(this.#last.error);
		}
	}

	#finish(error: Error | null): void {
		// The client keeps what the server had no room for: the target did not get it.
		if (!error && this.#conn?.buffered) error = new NetError("ECONNRESET", "the target closed before it took each byte", "relay-lost");
		this.#leave();
		if (!error) {
			this.events.ended();
			return this.events.closed(null);
		}
		const refused = (error as { code?: string }).code === "ECONNREFUSED";
		this.events.closed(error instanceof NetError ? error : new NetError(refused ? "ECONNREFUSED" : "ECONNRESET", error.message));
	}

	#leave(): void {
		this.#over = true;
		this.#drain?.cancel();
		this.#drain = undefined;
		this.#held = [];
		this.#early = [];
		clearTimeout(this.#linger);
		clearTimeout(this.#late);
		const { lane } = this;
		lane?.go(this);
		lane?.streams.delete(this);
		if (lane) lane.idleSince = Date.now();
		this.#detach(this);
	}

	fail(error: Error): void {
		if (this.#over) return;
		this.#conn?.destroy();
		this.#finish(error);
	}

	send(bytes: Uint8Array): void {
		if (this.#over) return;
		if (this.#last?.error) return this.#finish(this.#last.error);
		this.#written += bytes.length;
		if (this.#open) this.#conn!.write(bytes);
		else this.#early.push(bytes);
	}

	wake(): void {
		this.#drain?.check();
	}

	credit(count: number): void {
		if (count <= 0 || this.#over) return;
		this.wake();
		if (this.#over) return;
		this.#drain?.cancel();
		this.#drain = undefined;
		this.#room += count;
		this.#give();
	}

	end(): void {
		clearTimeout(this.#linger);
		if (this.#last || this.#over) return;
		this.#linger = setTimeout(() => {
			// While a guest of this socket does not read, the rest of the answer and the Close behind it wait in the socket.
			if (this.lane?.stopped) return this.end();
			this.fail(new NetError("ECONNRESET", "Wisp cannot tell the server that the guest ended", "no-half-close"));
		}, LINGER_MS);
	}

	reset(): void {
		if (this.#over) return;
		this.#conn?.destroy();
		this.#leave();
	}
}

/** Where a socket cannot stop to read (no WebSocketStream), it is the plain client: see from-backend.ts. */
export function wisp(options: WispOptions): Transport {
	if (!canPace()) return fromBackend(options.client(options.servers), options.resolve);
	const most = options.lanes ?? 16;
	const lanes = new Set<Lane>(), all = new Set<Stream>();
	let state: LinkState = "idle", retry = RETRY_FIRST_MS, udpWorks = true;
	let tidy: ReturnType<typeof setTimeout> | undefined;

	function say(next: LinkState): void {
		if (state === next || state === "closed") return;
		state = next;
		transport.onLink?.(transport.link);
	}

	function lane(): Lane {
		const l = new Lane(options, changed);
		lanes.add(l);
		scheduleTrim();
		if (state === "idle") say("connecting");
		return l;
	}

	function changed(l: Lane): void {
		if (!l.dead) {
			retry = RETRY_FIRST_MS;
			say("up");
			return;
		}
		lanes.delete(l);
		scheduleTrim();
		const waiting = [...l.streams].filter((s) => s.waits);
		for (const s of waiting) l.streams.delete(s);
		if (state === "closed") return;
		if (![...lanes].some((o) => o.up)) say(all.size ? "down" : "idle");
		if (waiting.length) again(waiting);
	}

	/** Open waiting connections on another lane, later and later while the server is away. */
	function again(waiting: Stream[]): void {
		setTimeout(() => {
			for (const s of waiting) if (s.waits && state !== "closed") s.attach(pick());
		}, retry);
		retry = Math.min(retry * 2, RETRY_MOST_MS);
	}

	/** The best lane is open, reads, and has the fewest connections. While none is open, all wait for the first. */
	function pick(): Lane {
		const cost = (l: Lane) => (l.up ? 0 : 2e6) + (l.stopped ? 1e6 : 0) + l.streams.size;
		const best = [...lanes].filter((l) => !l.dead).sort((a, b) => cost(a) - cost(b))[0];
		return !best || (best.stopped && room()) ? lane() : best;
	}

	/** Keep one open lane without connections ready for the next one. */
	function spare(): void {
		if (room() && ![...lanes].some((l) => !l.streams.size)) lane();
	}

	function room(): boolean {
		const count = (test: (l: Lane) => boolean) => [...lanes].filter(test).length;
		return lanes.size < LANES_ALL && count((l) => !l.stopped) < most && count((l) => !l.up) < OPENING;
	}

	/** Keep one spare while TCP streams are in use. Only unused lanes need a clock. */
	function unused(): Lane[] {
		const empty = [...lanes].filter((l) => !l.streams.size && !l.datagrams);
		return all.size ? empty.slice(1) : empty;
	}

	function scheduleTrim(): void {
		clearTimeout(tidy);
		if (state === "closed") return;
		const empty = unused();
		if (!empty.length) return;
		const next = Math.min(...empty.map((l) => l.idleSince + IDLE_MS));
		tidy = setTimeout(() => {
			for (const l of unused()) {
				if (l.idleSince + IDLE_MS > Date.now()) continue;
				lanes.delete(l);
				l.close();
			}
			scheduleTrim();
		}, Math.max(0, next - Date.now()));
		(tidy as { unref?: () => void }).unref?.();
	}

	const transport: Transport = {
		get link(): Link { return { state, rttMs: 0 }; },
		onLink: null,
		get udp() { return udpWorks; },
		headroom: 0,
		bounded: true,
		open(target, credit, events) {
			if (target.proto === "udp") {
				const l = pick();
				// Each event of it comes later than this call.
				const channel = datagrams(l.backend, target, events, {
					ready: l.ready,
					// A server without UDP closes the stream: the guest must hear it, and then no more is tried.
					blocked: () => { udpWorks = false; },
					gone() {
						l.datagrams--;
						l.idleSince = Date.now();
						scheduleTrim();
					},
				});
				l.datagrams++;
				scheduleTrim();
				l.watch();
				return channel;
			}
			const stream = new Stream(target, credit, events, (s) => {
				all.delete(s);
				scheduleTrim();
			});
			all.add(stream);
			stream.attach(pick());
			spare();
			scheduleTrim();
			return stream;
		},
		resolve: options.resolve,
		wake() {
			for (const stream of all) stream.wake();
			for (const l of [...lanes]) {
				if (l.streams.size || l.datagrams) l.probe();
				else l.close();
			}
		},
		close() {
			clearTimeout(tidy);
			say("closed");
			for (const s of [...all]) s.fail(new NetError("ECONNRESET", "the network is closed", "closed"));
			for (const l of [...lanes]) l.close();
		},
	};

	return transport;
}

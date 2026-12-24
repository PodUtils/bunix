// SPDX-License-Identifier: 0BSD
// The backend of the guest's network device: it joins unkernel's NetStack to
// a transport. NetStack ends the TCP connections of the guest; this module
// gives the far end credit only for bytes that NetStack took, and tells the
// guest about each end, reset and error.

import { Deadline } from "./deadline.ts";
import { Names } from "./names.ts";
import { refused } from "./refuse.ts";
import { NetError, type Channel, type Transport } from "./transport.ts";
import type { Address, NetBackend, NetConnection, NetConnectionEvents, NetDatagramEvents, NetDatagramSocket } from "./unkernel.ts";
import { watchWake } from "./wake.ts";
import { Budget, RecvWindow, defaultLimits, type WindowLimits } from "./window.ts";

export interface GuestNetOptions {
	/** The open connection count or a byte counter changed. */
	changed?: () => void;
	log?: (line: string) => void;
	window?: Partial<WindowLimits>;
	/**
	 * Ports where the client always speaks first. The guest's connect succeeds
	 * at once there, and its first bytes travel with the request, which saves
	 * one round trip. A refused connection then shows as a reset. Default 80
	 * and 443; an empty list gives each port the exact answer.
	 */
	eagerPorts?: readonly number[];
	/**
	 * Held bytes past the credit, of all connections together, over a transport
	 * with no flow control. Then the one that holds the most is cut.
	 */
	excess?: number;
}

export interface GuestNetStats {
	open: number;
	/** Bytes that wait in this module for the guest. */
	held: number;
	/** Bytes of the guest that wait for the transport. */
	unsent: number;
	/** Windows given to the far end and not used yet. */
	windows: number;
	received: number;
	sent: number;
}

export interface GuestNet extends NetBackend {
	udp(addr: Address, ev: NetDatagramEvents): NetDatagramSocket;
	stats(): GuestNetStats;
	wake(): void;
	readonly names: Names;
	close(): void;
}

/** A guest that did not read for this long gets a small window again. */
const LONG_PAUSE_MS = 1000;
/** Keep a channel without progress for at most five minutes. */
const DRAIN_MS = 300_000;

interface Shared {
	changed?: () => void;
	transport: Transport;
	limits: WindowLimits;
	budget: Budget;
	excess: number;
	streams: Set<Stream>;
	received: number;
	sent: number;
}

class Stream implements NetConnection {
	held: Uint8Array[] = [];
	heldBytes = 0;
	buffered = 0;
	readonly window: RecvWindow;
	readonly #shared: Shared;
	readonly #ev: NetConnectionEvents;
	readonly #channel: Channel;
	#connected = false;
	#paused = false;
	#pausedAt = 0;
	#guestEnded = false;
	#farEnded = false;
	#endTold = false;
	#closing = false;
	#error: NetError | null = null;
	#done = false;
	readonly #deadline = new Deadline(DRAIN_MS, () => this.cut(this.#error ?? new NetError("ECONNRESET",
		"the connection stopped making progress", this.#paused ? "slow-reader" : undefined)));

	constructor(shared: Shared, addr: Address, others: readonly string[], eager: boolean, ev: NetConnectionEvents) {
		this.#shared = shared;
		this.#ev = ev;
		this.window = new RecvWindow(shared.limits, shared.budget, performance.now());
		shared.streams.add(this);
		this.#deadline.touch();
		shared.changed?.();
		this.#channel = shared.transport.open({ proto: "tcp", host: addr.host, port: addr.port, others }, this.window.size, {
			opened: () => this.#connect(),
			data: (bytes) => this.#data(bytes),
			sent: (count) => {
				if (this.#done) return;
				this.buffered -= count;
				if (count && !this.#paused && !this.#closing) this.#deadline.touch();
				ev.onDrain();
			},
			ended: () => {
				this.#farEnded = true;
				this.#settle();
			},
			closed: (error) => {
				if (this.#done) return;
				// A guest that reads gets the bytes in front of the error first. One whose own
				// bytes wait would wait with them for ever, so it hears the error now.
				if (error && this.buffered > 0) return this.#finish(error);
				this.#closing = true;
				this.#error = error;
				this.#deadline.touch();
				if (!error) this.#farEnded = true;
				this.#settle();
			},
		});
		// NetStack stores this object after connect() returns.
		if (eager) queueMicrotask(() => this.#connect());
	}

	#connect(): void {
		if (this.#connected || this.#done) return;
		this.#connected = true;
		this.#deadline.touch();
		this.#ev.onConnect();
	}

	#data(bytes: Uint8Array): void {
		if (this.#done) return;
		this.#shared.received += bytes.length;
		this.#shared.changed?.();
		// A credit can bring bytes at once, while older ones still wait in resume().
		if (!this.#paused && !this.held.length) return this.#deliver(bytes);
		this.held.push(bytes);
		this.heldBytes += bytes.length;
		if (this.#shared.transport.bounded || this.past <= 0) return;
		let sum = 0, most: Stream = this;
		for (const s of this.#shared.streams) {
			sum += Math.max(0, s.past);
			if (s.past > most.past) most = s;
		}
		if (sum > this.#shared.excess) most.cut();
	}

	/** Held bytes past the credit. */
	get past(): number { return this.heldBytes - this.window.size; }

	wake(): void { this.#deadline.check(); }

	cut(error = new NetError("ECONNRESET", "the guest reads too slowly", "slow-reader")): void {
		if (this.#done) return;
		this.#release();
		this.#channel.reset();
		this.#ev.onClose(error);
	}

	#deliver(bytes: Uint8Array): void {
		this.#ev.onData(bytes);
		if (this.#done) return;
		if (bytes.length) this.#deadline.touch();
		const credit = this.window.take(bytes.length, performance.now(), this.#shared.transport.link.rttMs);
		if (credit && !this.#farEnded) this.#channel.credit(credit);
	}

	/**
	 * Tell the guest about the end or the error, after each byte in front of it.
	 * An error takes the place of the end: a program that sees an end first goes
	 * away with success. While the guest still sends to a target that is gone,
	 * nothing is final: its next bytes are a reset, as on each network.
	 */
	#settle(): void {
		if (this.#done || this.held.length) return;
		if (this.#farEnded && !this.#endTold && !this.#error) {
			this.#endTold = true;
			this.#ev.onEnd();
		}
		if (this.#closing && !this.#done && (this.#error || this.#guestEnded)) this.#finish(this.#error);
	}

	#finish(error: Error | null): void {
		this.#release();
		this.#ev.onClose(error);
	}

	#release(): void {
		this.#done = true;
		this.#deadline.clear();
		this.held = [];
		this.heldBytes = 0;
		this.window.close();
		this.#shared.streams.delete(this);
		this.#shared.changed?.();
	}

	write(data: Uint8Array): void {
		if (this.#done || !data.length) return;
		if (this.#closing) {
			if (this.#error) return this.#finish(this.#error);
			this.#error = new NetError("ECONNRESET", "the target is gone", "relay-lost");
			return this.#settle();
		}
		this.buffered += data.length;
		this.#shared.sent += data.length;
		this.#shared.changed?.();
		// `data` is a part of one frame that NetStack copied out of the guest and
		// does not use again. Its headers in front are the transport's headroom.
		this.#channel.send(data);
	}

	end(): void {
		if (this.#done || this.#guestEnded) return;
		this.#guestEnded = true;
		if (this.#closing) this.#settle();
		else this.#channel.end();
	}

	destroy(): void {
		if (this.#done) return;
		// NetStack also calls this after a good end of the two sides. The bytes of
		// the guest can still be on their way, and a reset would lose them.
		const complete = this.#guestEnded && this.#farEnded;
		this.#release();
		if (!complete) this.#channel.reset();
	}

	pause(): void {
		if (this.#paused || this.#done) return;
		this.#paused = true;
		this.#pausedAt = performance.now();
		this.#deadline.touch();
	}

	resume(): void {
		if (!this.#paused || this.#done) return;
		this.#paused = false;
		this.#deadline.touch();
		if (performance.now() - this.#pausedAt > LONG_PAUSE_MS) this.window.shrink();
		while (this.held.length && !this.#paused && !this.#done) {
			const bytes = this.held.shift()!;
			this.heldBytes -= bytes.length;
			this.#deliver(bytes);
		}
		this.#settle();
	}
}

/** The network backend of unkernel (`net`, or `new NetStack({ backend })`) over `transport`. */
export function guestNet(transport: Transport, options: GuestNetOptions = {}): GuestNet {
	const limits = { ...defaultLimits(), ...options.window };
	const eager = new Set(options.eagerPorts ?? [80, 443]);
	const names = new Names(transport);
	const shared: Shared = {
		transport, limits, budget: new Budget(limits.total), excess: options.excess ?? 32 << 20,
		streams: new Set(), received: 0, sent: 0, changed: options.changed,
	};
	let state = transport.link.state, closed = false;
	const gone = () => new NetError("ECONNRESET", "the network is closed", "closed");
	transport.onLink = (link) => {
		if (link.state === "down") options.log?.("[net] the link is lost; connections wait for the next one");
		if (link.state === "up" && state === "down") options.log?.("[net] the link is up again");
		state = link.state;
	};
	const datagrams = new Map<Deadline, (error?: NetError) => void>();
	const wake = () => {
		if (closed) return;
		for (const stream of shared.streams) stream.wake();
		for (const deadline of datagrams.keys()) deadline.check();
		transport.wake?.();
	};
	const stopWatch = watchWake(wake);

	return {
		names, wake,
		connect(addr, ev) {
			if (closed) return refused(ev, gone());
			if (!shared.budget.free) return refused(ev, new NetError("EAGAIN", "all receive windows are in use"));
			let to: ReturnType<Names["real"]>;
			try {
				to = names.real(addr.host);
			} catch (error) {
				return refused(ev, error as Error);
			}
			return new Stream(shared, { host: to.host, port: addr.port }, to.others, eager.has(addr.port), ev);
		},
		udp(addr, ev) {
			let done = false;
			// For datagrams the interface of unkernel takes the end during udp().
			const refuse = (error: Error) => {
				ev.onClose(error);
				return { send() {}, close() {} };
			};
			if (closed) return refuse(gone());
			if (!transport.udp) return refuse(new NetError("ECONNREFUSED", "this network path carries no UDP", "no-udp"));
			let host: string;
			try {
				host = names.real(addr.host).host;
			} catch (error) {
				return refuse(error as Error);
			}
			const idle: Deadline = new Deadline(DRAIN_MS, () => cut(new NetError("ETIMEDOUT", "the UDP flow was idle")));
			const leave = () => {
				if (done) return false;
				done = true;
				idle.clear();
				datagrams.delete(idle);
				return true;
			};
			const cut = (error?: NetError) => {
				if (!leave()) return;
				channel.reset();
				if (error) ev.onClose(error);
			};
			const channel = transport.open({ proto: "udp", host, port: addr.port }, 0, {
				opened() {},
				data: (bytes) => {
					if (done) return;
					idle.touch();
					ev.onMessage(bytes);
				},
				sent() {},
				ended() {},
				closed: (error) => { if (leave()) ev.onClose(error); },
			});
			if (!done) {
				datagrams.set(idle, cut);
				idle.touch();
			}
			return {
				send(data) {
					if (done) return;
					idle.touch();
					channel.send(data);
				},
				close: () => cut(),
			};
		},
		lookup: (name) => names.lookup(name),
		stats() {
			let held = 0, unsent = 0, windows = 0;
			for (const s of shared.streams) {
				held += s.heldBytes;
				unsent += s.buffered;
				windows += s.window.open;
			}
			return { open: shared.streams.size, held, unsent, windows, received: shared.received, sent: shared.sent };
		},
		close() {
			if (closed) return;
			closed = true;
			stopWatch();
			for (const stream of shared.streams) stream.cut(gone());
			for (const cut of datagrams.values()) cut(gone());
			transport.close();
		},
	};
}

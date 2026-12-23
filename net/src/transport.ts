// SPDX-License-Identifier: 0BSD
// The way out of the page. The guest's network device needs only this
// interface, so a relay client, the sockets of a native host and a test
// double are the same to it.
//
// Rules for a transport:
//   * It gives `data` only within the credit that the page gave. It stops
//     the far end when the credit is used up. It keeps no unbounded queue.
//   * It calls no event before `open` returns.
//   * `opened` comes after the bytes that `send` took before it went out, and
//     for UDP too: it says that the way takes datagrams.
//   * `closed` is the last event of a channel and comes once. It does not
//     come after `reset`.
//   * A channel whose two sides ended closes itself with `closed(null)`,
//     after the far end took each byte.
//   * When the link is lost, a transport that can resume keeps its channels
//     and reports the state `down`. A transport that cannot resume closes
//     them with an error.

/** The words that the guest can tell apart. Each other failure is `EIO`. */
export type FailCode = "ECONNREFUSED" | "ETIMEDOUT" | "EHOSTUNREACH" | "ECONNRESET" | "EACCES" | "ENOTFOUND" | "EAGAIN" | "EIO";

/**
 * Why, for the page and for tests. The message of an error is for a log: no
 * code reads it, and the page has its own sentences.
 */
export type Why =
	| "relay-lost" | "relay-limit" | "relay-away" | "target-unreached" | "no-half-close"
	| "slow-reader" | "no-way" | "no-door" | "no-udp" | "old-address" | "closed";

export class NetError extends Error {
	readonly code: FailCode;
	readonly why: Why | undefined;
	constructor(code: FailCode, message: string, why?: Why) {
		super(message);
		this.name = "NetError";
		this.code = code;
		this.why = why;
	}
}

export interface Target {
	proto: "tcp" | "udp";
	/** An IPv4 or IPv6 address, or a name that the far side resolves. */
	host: string;
	port: number;
	/** Other addresses of the same service, to try when `host` does not answer. */
	others?: readonly string[];
}

export interface ChannelEvents {
	/** The far end accepted the connection. */
	opened(): void;
	/** Bytes of the far end; for UDP, one datagram. The receiver owns them. */
	data(bytes: Uint8Array): void;
	/** `count` more bytes of `send` left the memory that counts as not sent. */
	sent(count: number): void;
	/** The far end sends no more bytes. */
	ended(): void;
	closed(error: NetError | null): void;
}

export interface Channel {
	/**
	 * Send bytes; for UDP, one datagram, which can be lost. The transport owns
	 * `bytes` from now on, and the `headroom` bytes in front of them in their
	 * buffer, when the buffer has so many. It is legal before `opened`.
	 */
	send(bytes: Uint8Array): void;
	/** The page has room for `count` more bytes. UDP needs no credit. */
	credit(count: number): void;
	/** End this side; the far end can still send. */
	end(): void;
	/** Stop at once, both ways. */
	reset(): void;
}

/**
 * `idle`: no link, and none is necessary now. `connecting`: the first link
 * comes. `up`. `down`: the link is lost, the channels wait for the next one.
 * `closed`: the transport is not usable again.
 */
export type LinkState = "idle" | "connecting" | "up" | "down" | "closed";

export interface Link {
	readonly state: LinkState;
	/** The round trip to the far side in ms; 0 when it is not known or local. */
	readonly rttMs: number;
}

export interface Answer {
	/** Addresses in text form. An empty list: the name exists without them. */
	addresses: string[];
	/** Seconds that the answer stays correct. */
	ttl: number;
}

export interface Transport {
	readonly link: Link;
	/** The transport calls it after each change of `link.state`. */
	onLink: ((link: Link) => void) | null;
	/** Whether `open` takes UDP. It can change when the link comes up. */
	readonly udp: boolean;
	/** The free bytes that the transport wants in front of `send`'s bytes. */
	readonly headroom: number;
	/**
	 * False when the transport cannot stop the far end (Wisp). The page then
	 * resets a channel that sends too much past its credit.
	 */
	readonly bounded: boolean;
	/** `credit`: the bytes that the far end can send before the first `credit()`. */
	open(target: Target, credit: number, events: ChannelEvents): Channel;
	/** Resolve a name. It rejects with a NetError; `ENOTFOUND`: no such name. */
	resolve(name: string, family: 4 | 6): Promise<Answer>;
	/** Whether a rule asks for this name: `open` then gets the name and not one of its addresses. */
	named?(name: string): boolean;
	/** The host slept or its network changed: examine the link now. */
	wake?(): void;
	close(): void;
}

// SPDX-License-Identifier: 0BSD
// The guest's network card over a MessagePort. The TCP and UDP state of the
// host side (the SDK's NetStack and its backend) is in another worker, so it
// lives on when the kernel's worker is replaced: open connections survive a
// compaction.
//
// Before a freeze the kernel's side sends "pause". The host side then keeps
// its frames back and answers "paused"; all frames sent before that answer
// are in the guest when it freezes. The next kernel's side sends "resume".
// The first frame with something in it that waits after a pause sends "want": a
// parked guest wakes for it.

import { CodedError } from "./codes.ts";

export type LinkMessage =
	| { t: "frames"; f: Uint8Array<ArrayBuffer>[] }
	/** `id`: names the pause, so that a late answer does not count for the next one. */
	| { t: "pause" | "paused"; id: number }
	| { t: "resume" | "want" };

/** The host side answers in some ms. A worker that ended never does. */
const PAUSE_MS = 2000;

/** What the kernel's side needs of the SDK's Kernel. */
interface FrameSink {
	receiveFrame(frame: Uint8Array): void;
}

/** The SDK's NetDevice, as far as this file uses it. */
export interface NetCard {
	mac?: Uint8Array;
	attach?(kernel: never): void;
	send(frame: Uint8Array): void;
	close?(): void;
}

/** Collects frames and posts them together at the end of the current task. */
class Batch {
	#port: MessagePort;
	#f: Uint8Array<ArrayBuffer>[] = [];
	constructor(port: MessagePort) {
		this.#port = port;
	}
	/** `frame` must own its buffer or be copied by the caller. */
	add(frame: Uint8Array<ArrayBuffer>): void {
		if (this.#f.push(frame) === 1) queueMicrotask(() => this.flush());
		if (this.#f.length >= 128) this.flush();
	}
	flush(): void {
		if (!this.#f.length) return;
		const f = this.#f;
		this.#f = [];
		this.#port.postMessage({ t: "frames", f } satisfies LinkMessage, f.map((x) => x.buffer));
	}
}

const own = (f: Uint8Array): Uint8Array<ArrayBuffer> =>
	f.byteLength === f.buffer.byteLength && f.buffer instanceof ArrayBuffer ? f as Uint8Array<ArrayBuffer> : f.slice();

/** The kernel's side: a network card for createKernel({ net }). */
export class GuestLink implements NetCard {
	readonly mac: Uint8Array;
	/** Frames in both directions, for the test if the guest is busy. */
	frames = 0;
	/** The host side has a frame for a guest that is paused. */
	onWant: (() => void) | null = null;
	#port: MessagePort;
	#out: Batch;
	#kernel: FrameSink | null = null;
	/** Frames that came before the guest's driver was up. */
	#early: Uint8Array[] = [];
	#paused: (() => void) | null = null;
	#pauses = 0;

	constructor(port: MessagePort, mac: Uint8Array) {
		this.#port = port;
		this.mac = mac;
		this.#out = new Batch(port);
		port.onmessage = (e: MessageEvent<LinkMessage>) => {
			const m = e.data;
			if (m.t === "frames") for (const f of m.f) this.#deliver(f);
			else if (m.t === "paused") {
				if (m.id === this.#pauses) this.#paused?.();
			}
			else if (m.t === "want") this.onWant?.();
		};
	}

	#deliver(f: Uint8Array): void {
		this.frames++;
		if (this.#kernel) this.#kernel.receiveFrame(f);
		else if (this.#early.length < 256) this.#early.push(f);
	}

	attach(kernel: FrameSink): void {
		this.#kernel = kernel;
		for (const f of this.#early.splice(0)) kernel.receiveFrame(f);
		this.resume();
	}

	send(frame: Uint8Array): void {
		this.frames++;
		this.#out.add(own(frame));
	}

	/** Resolves when the host side holds its frames back and the earlier ones are here. It rejects if that takes too long, or with the reason of `signal`. */
	async pause(signal?: AbortSignal, idleFrames?: number): Promise<void> {
		this.#out.flush();
		signal?.throwIfAborted();
		const { promise, resolve, reject } = Promise.withResolvers<void>(), stop = () => reject(signal!.reason as Error);
		const t = setTimeout(() => reject(new CodedError("device-busy", "the network does not answer")), PAUSE_MS);
		signal?.addEventListener("abort", stop);
		this.#paused = resolve;
		this.#port.postMessage({ t: "pause", id: ++this.#pauses } satisfies LinkMessage);
		try {
			await promise;
			// The pause reply follows all frames sent before the host stopped delivery.
			if (idleFrames !== undefined && this.frames !== idleFrames) throw new CodedError("save-cancelled", "network");
		} finally {
			clearTimeout(t);
			signal?.removeEventListener("abort", stop);
			this.#paused = null;
		}
	}

	resume(): void {
		this.#port.postMessage({ t: "resume" } satisfies LinkMessage);
	}

	close(): void {
		this.#out.flush();
		this.#kernel = null;
	}
}

/**
 * Whether a parked guest must wake for this frame: it brings data, or a new
 * connection. An acknowledgement, the end of a connection or an ARP waits
 * with the others until the guest goes on for another reason.
 */
export function wakes(f: Uint8Array): boolean {
	const dv = new DataView(f.buffer, f.byteOffset, f.byteLength), type = f.length >= 34 ? dv.getUint16(12) : 0;
	if (type !== 0x0800) return type === 0x86dd;
	const ip = 14 + (f[14]! & 15) * 4, end = 14 + dv.getUint16(16), proto = f[23]!;
	if (proto !== 6 || f.length < ip + 20) return proto === 17;
	const SYN = 2, data = end - ip - (f[ip + 12]! >> 4) * 4;
	return data > 0 || (f[ip + 13]! & SYN) !== 0;
}

/** Bytes that wait for a guest that is away. More are dropped, and TCP sends them again. */
const HELD_MAX = 4 * 1048576;

/** The host's side: it looks like a kernel to the SDK's NetStack. */
export class HostLink {
	card!: NetCard;
	#out: Batch | null = null;
	#held: Uint8Array<ArrayBuffer>[] = [];
	#heldBytes = 0;
	#open = false;
	/** Tell the kernel's side that a frame waits. */
	#want: (() => void) | null = null;
	dropped = 0;

	constructor(card: NetCard) {
		this.#use(card);
	}

	#use(card: NetCard): void {
		this.card = card;
		card.attach?.({ receiveFrame: (f: Uint8Array) => { if (this.card === card) this.#toGuest(own(f)); } } as never);
	}

	/** Another host side for the same guest. The new one answers the open connections with a reset. */
	swap(card: NetCard): void {
		this.card.close?.();
		this.#use(card);
	}

	/** A new kernel worker has the other end of `port`. */
	connect(port: MessagePort): void {
		this.#open = false;
		this.#want = null;
		const out = this.#out = new Batch(port);
		port.onmessage = (e: MessageEvent<LinkMessage>) => {
			if (this.#out !== out) return;
			const m = e.data;
			if (m.t === "frames") for (const f of m.f) this.card.send(f);
			else if (m.t === "pause") {
				this.#open = false;
				out.flush();
				port.postMessage({ t: "paused", id: m.id } satisfies LinkMessage);
				this.#want = () => port.postMessage({ t: "want" } satisfies LinkMessage);
			} else if (m.t === "resume") {
				this.#open = true;
				this.#want = null;
				for (const f of this.#held.splice(0)) out.add(f);
				this.#heldBytes = 0;
			}
		};
	}

	#toGuest(f: Uint8Array<ArrayBuffer>): void {
		if (this.#open) return this.#out!.add(f);
		if (this.#want && wakes(f)) {
			this.#want();
			this.#want = null;
		}
		if (this.#heldBytes + f.length > HELD_MAX) {
			this.dropped++;
			return;
		}
		this.#held.push(f);
		this.#heldBytes += f.length;
	}
}

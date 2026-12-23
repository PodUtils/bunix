// SPDX-License-Identifier: 0BSD
// The messages between the kernel's worker (worker.ts) and the page (view.ts),
// on a MessagePort of their own, and the ring that says what to draw.

import type { SoundEvent, SoundFormat, SoundState } from "unkernel-sdk/core/sound.ts";

/** The vsock port of the guest's desktop agent (guest/agent.c). */
export const AGENT_PORT = 1030;
/** The vsock port of the page that the relay of the windows calls (wlandr --link vsock:2:1023). */
export const WINDOWS_PORT = 1023;

export type ToGuest =
	/** The size of the picture in pixels, and pixels for each inch. */
	| { t: "size"; width: number; height: number; dpi: number }
	/** A Linux key code. */
	| { t: "key"; code: number; down: boolean }
	/** The pointer, 0 to 1 across the picture. */
	| { t: "move"; x: number; y: number }
	| { t: "button"; code: number; down: boolean }
	/** Clicks of the wheel, up is positive. */
	| { t: "wheel"; clicks: number }
	/** Let go of all keys and buttons: the page lost the focus. */
	| { t: "release" }
	/** Connect to the agent of the guest, again and again until it answers. */
	| { t: "agent"; on: boolean }
	| { t: "agent-data"; data: Uint8Array };

export type ToPage =
	/** The picture is another one, or there is none. `pixels` is BGRX. Without shared memory it is null, and "pixels" brings each part. */
	| { t: "screen"; screen: Screen | null }
	/** The ring is not empty any more. */
	| { t: "wake" }
	| { t: "pixels"; x: number; y: number; width: number; height: number; data: Uint8Array<ArrayBuffer> }
	/** BGRA with premultiplied alpha; null hides the pointer. */
	| { t: "cursor"; cursor: { width: number; height: number; hotX: number; hotY: number; pixels: Uint8Array<ArrayBuffer> } | null }
	| { t: "sound"; state: SoundState; event: SoundEvent }
	| { t: "chunk"; data: Uint8Array<ArrayBuffer>; format: SoundFormat; state: SoundState }
	| { t: "agent"; up: boolean }
	| { t: "agent-data"; data: Uint8Array }
	/** The relay of the windows called: its stream. A new one replaces the last. */
	| { t: "windows"; readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }
	/** The guest reads the keyboard and the pointer. */
	| { t: "input"; keyboard: boolean; pointer: boolean };

export interface Screen {
	width: number;
	height: number;
	stride: number;
	/** The first pixel in `pixels`. */
	offset: number;
	pixels: Uint8Array | null;
	ring: Int32Array | null;
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Rectangles in the ring at most. More of them become one that holds all. */
const SLOTS = 64;
const HEAD = 0, TAIL = 1, FULL = 2, HDR = 4;

/**
 * Changed rectangles from the worker to the page, in shared memory. One side
 * writes, the other reads. When it is full, the page draws the whole picture.
 */
export class DamageRing {
	readonly array: Int32Array;

	constructor(array = new Int32Array(new SharedArrayBuffer((HDR + SLOTS * 4) * 4))) {
		this.array = array;
	}

	/** Returns whether the reader must be woken. */
	push(r: Rect): boolean {
		const a = this.array, head = Atomics.load(a, HEAD), tail = Atomics.load(a, TAIL);
		if (head - tail >= SLOTS) {
			Atomics.store(a, FULL, 1);
			return false;
		}
		const at = HDR + (head % SLOTS) * 4;
		a[at] = r.x;
		a[at + 1] = r.y;
		a[at + 2] = r.width;
		a[at + 3] = r.height;
		Atomics.store(a, HEAD, head + 1);
		return head === tail;
	}

	/** Take all rectangles: a list, or "all" when some were lost. */
	take(): Rect[] | "all" {
		const a = this.array, head = Atomics.load(a, HEAD), out: Rect[] = [];
		for (let i = Atomics.load(a, TAIL); i < head; i++) {
			const at = HDR + (i % SLOTS) * 4;
			out.push({ x: a[at]!, y: a[at + 1]!, width: a[at + 2]!, height: a[at + 3]! });
		}
		Atomics.store(a, TAIL, head);
		return Atomics.exchange(a, FULL, 0) ? "all" : out;
	}

	/** Nothing to draw. Look again after take(), because the writer wakes the reader only at an empty ring. */
	get empty(): boolean {
		return Atomics.load(this.array, HEAD) === Atomics.load(this.array, TAIL) && !Atomics.load(this.array, FULL);
	}
}

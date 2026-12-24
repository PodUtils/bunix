// SPDX-License-Identifier: 0BSD
// The messages between the kernel's worker (worker.ts) and the page (view.ts),
// on a MessagePort of their own, and the ring that says what to draw. No type
// of the SDK is in it, so the page and another host can use it.
//
// Each side sends "hello" first. A side that does not know the version of the
// other one closes the port, and reads nothing else. An ability is a word in
// `can`: a side uses only what both have, and passes over words that it does
// not know. A change that an old side would read wrong needs a new version.

export const VERSION = 1;

/** What a side can do. */
export type Ability =
	/** Pictures of a display, with "wake" and a ring or with "pixels". */
	| "screen"
	/** The pictures are in shared memory. */
	| "shared"
	| "cursor" | "input" | "sound" | "agent"
	/** Displays after the first one, each for the window of one program. */
	| "displays";

export interface Hello {
	t: "hello";
	version: number;
	can: readonly string[];
}

/** Why the other side cannot be used, or null. */
export function refuse(first: unknown): string | null {
	const m = first as Partial<Hello> | null;
	if (typeof m !== "object" || m?.t !== "hello" || !Number.isInteger(m.version) || !Array.isArray(m.can)) return "the desktop's first message is not a greeting";
	return m.version === VERSION ? null : `the desktop speaks version ${m.version}, and this side knows ${VERSION}`;
}

/** The guest's displays have numbers. The first one is 0. */
export type DisplayId = number;

/** PCM of the guest: interleaved, little endian. */
export interface Pcm {
	/** Frames each second. */
	rate: number;
	channels: number;
	/** "u8": unsigned 8 bit. "s16": signed 16 bit. */
	sample: "u8" | "s16";
}

/** The vsock port of the guest's desktop agent (guest/agent.c). */
export const AGENT_PORT = 1030;

export type ToGuest =
	| Hello
	/** The size of the picture in pixels, and pixels for each inch. A display after the first one is on with it. */
	| { t: "size"; display: DisplayId; width: number; height: number; dpi: number }
	/** A display after the first one is off. */
	| { t: "off"; display: DisplayId }
	/** Another window shows this display: its pictures go to this port (ToOutlet comes back on it). A new port replaces the last. */
	| { t: "show"; display: DisplayId; port: MessagePort }
	/** A Linux key code. */
	| { t: "key"; code: number; down: boolean }
	/** The pointer, 0 to 1 across the picture of this display. `pixel`: the same place on the screen of X, which has all displays. */
	| { t: "move"; display: DisplayId; x: number; y: number; pixel?: { x: number; y: number } }
	| { t: "button"; code: number; down: boolean }
	/** The wheel, or two fingers on a touchpad, in 1/120 of a click. Up and right are positive. */
	| { t: "scroll"; up: number; right: number }
	/** Send the whole picture again (without shared memory). */
	| { t: "all" }
	/** The last "pixels" are drawn. */
	| { t: "drawn" }
	/** The page shows the desktop no more. The devices and the programs of the guest stay. */
	| { t: "bye" }
	/** Let go of all keys and buttons: the page lost the focus. */
	| { t: "release" }
	/** Connect to the agent of the guest, again and again until it answers. */
	| { t: "agent"; on: boolean }
	| { t: "agent-data"; data: Uint8Array };

/** From a window that shows one display, on the port of "show". */
export type ToOutlet =
	| Hello
	| { t: "all" }
	| { t: "drawn" }
	/** Whether somebody can see the window. */
	| { t: "look"; on: boolean };

export type ToPage =
	/** `probe`: shared memory, for a window that does not know whether it can have some. It gets "messageerror" if not. */
	| (Hello & { probe?: SharedArrayBuffer | null })
	/** The picture is another one, or there is none. `pixels` is BGRX. Without shared memory it is null, and "pixels" brings each part. */
	| { t: "screen"; display: DisplayId; screen: Screen | null }
	/** The ring is not empty any more. */
	| { t: "wake"; display: DisplayId }
	/** Answer with "drawn": the next ones wait for it. */
	| { t: "pixels"; display: DisplayId; parts: (Rect & { data: Uint8Array<ArrayBuffer> })[] }
	/** BGRA with premultiplied alpha; null hides the pointer. */
	| { t: "cursor"; cursor: { width: number; height: number; hotX: number; hotY: number; pixels: Uint8Array<ArrayBuffer> } | null }
	/** A program opened the sound card, chose a format, started, stopped, or closed it. `pcm` is null before it chose one. */
	| { t: "sound"; event: "open" | "format" | "start" | "stop" | "drain" | "close"; pcm: Pcm | null }
	| { t: "samples"; pcm: Pcm; data: Uint8Array<ArrayBuffer> }
	| { t: "agent"; up: boolean }
	| { t: "agent-data"; data: Uint8Array }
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
	/** Where the display is in the whole picture of the guest, and how large that is. */
	root: Rect;
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Rectangles in the ring at most, a power of two. More of them become one that holds all. */
const SLOTS = 64;
const HEAD = 0, TAIL = 1, FULL = 2, AWAKE = 3, HDR = 4;

/**
 * Changed rectangles from the worker to the page, in shared memory. One side
 * writes, the other reads. When it is full, the page draws the whole picture.
 * The two run at the same time. So the writer sets a flag after each
 * rectangle, and sends a "wake" when the flag was not set. The reader clears
 * the flag first and reads after that: a rectangle that comes later sets it
 * again.
 */
export class DamageRing {
	readonly array: Int32Array;

	constructor(array: Int32Array = new Int32Array(new SharedArrayBuffer((HDR + SLOTS * 4) * 4))) {
		this.array = array;
	}

	/** Returns whether the reader must be woken. */
	push(r: Rect): boolean {
		// The counters run over; their distance and their slot stay right.
		const a = this.array, head = Atomics.load(a, HEAD);
		if (((head - Atomics.load(a, TAIL)) >>> 0) >= SLOTS) Atomics.store(a, FULL, 1);
		else {
			const at = HDR + (head & (SLOTS - 1)) * 4;
			a[at] = r.x;
			a[at + 1] = r.y;
			a[at + 2] = r.width;
			a[at + 3] = r.height;
			Atomics.store(a, HEAD, (head + 1) | 0);
		}
		return Atomics.exchange(a, AWAKE, 1) === 0;
	}

	/** Take all rectangles: a list, or "all" when some were lost. */
	take(): Rect[] | "all" {
		const a = this.array, out: Rect[] = [];
		Atomics.store(a, AWAKE, 0);
		const full = Atomics.exchange(a, FULL, 0), head = Atomics.load(a, HEAD);
		for (let i = Atomics.load(a, TAIL); i !== head; i = (i + 1) | 0) {
			const at = HDR + (i & (SLOTS - 1)) * 4;
			out.push({ x: a[at]!, y: a[at + 1]!, width: a[at + 2]!, height: a[at + 3]! });
		}
		Atomics.store(a, TAIL, head);
		return full ? "all" : out;
	}
}

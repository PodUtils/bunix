// SPDX-License-Identifier: 0BSD
// The pictures of one display of the guest, on their way to one page. The page
// with the whole desktop has one, and each browser window with a program of
// its own has one more. With shared memory only the changed rectangles are
// told. Without it (a window that the browser keeps in another process) their
// pixels are sent, and the next ones wait until the last ones are drawn: a slow
// window gets fewer pictures, and never old ones.

import type { VirtioGpu } from "unkernel-sdk/core/virtio-gpu.ts";
import { DamageRing, type DisplayId, type Rect, type ToPage } from "./protocol.ts";

/** So many changed parts are sent one by one; more of them become one that holds all. */
const PARTS = 16;

export class Outlet {
	readonly display: DisplayId;
	#gpu: () => VirtioGpu | undefined;
	#post: (m: ToPage, transfer?: Transferable[]) => void;
	#shared: boolean;
	#ring: DamageRing | null = null;
	/** Changed parts that the page did not get yet. */
	#parts: Rect[] = [];
	/** The page has not drawn the last pixels yet. */
	#busy = false;
	/** Nobody looks at the window. */
	#idle = false;

	constructor(display: DisplayId, gpu: () => VirtioGpu | undefined, shared: boolean, post: (m: ToPage, transfer?: Transferable[]) => void) {
		this.display = display;
		this.#gpu = gpu;
		this.#shared = shared && typeof SharedArrayBuffer !== "undefined";
		this.#post = post;
	}

	/** The guest shows another picture, or the page wants all of it. */
	screen(): void {
		const { display } = this, s = this.#gpu()?.scanoutPixels(display);
		this.#parts = [];
		this.#busy = false;
		if (!s) {
			this.#ring = null;
			return this.#post({ t: "screen", display, screen: null });
		}
		const { width, height, stride, offset, pixels, root } = s;
		const shared = this.#shared && pixels.buffer instanceof SharedArrayBuffer;
		this.#ring = shared ? new DamageRing() : null;
		this.#post({ t: "screen", display, screen: { width, height, stride, offset, root, pixels: shared ? pixels : null, ring: this.#ring?.array ?? null } });
		if (!shared) this.damage({ x: 0, y: 0, width, height });
	}

	damage(r: Rect): void {
		if (this.#ring) {
			if (this.#ring.push(r)) this.#post({ t: "wake", display: this.display });
			return;
		}
		this.#parts.push(r);
		if (this.#parts.length > PARTS) this.#parts = [around(this.#parts)];
		this.#send();
	}

	/** The page has drawn the last pixels. */
	drawn(): void {
		this.#busy = false;
		this.#send();
	}

	/** Without shared memory nothing is copied for a window that nobody sees. */
	look(on: boolean): void {
		this.#idle = !on;
		if (on) this.#send();
	}

	#send(): void {
		if (this.#busy || this.#idle || !this.#parts.length) return;
		const s = this.#gpu()?.scanoutPixels(this.display);
		if (!s) return;
		const parts = this.#parts.map((r) => {
			const data = new Uint8Array(r.width * r.height * 4);
			for (let y = 0; y < r.height; y++) {
				const at = s.offset + (r.y + y) * s.stride + r.x * 4;
				data.set(s.pixels.subarray(at, at + r.width * 4), y * r.width * 4);
			}
			return { ...r, data };
		});
		this.#parts = [];
		this.#busy = true;
		this.#post({ t: "pixels", display: this.display, parts }, parts.map((p) => p.data.buffer));
	}
}

/** The smallest rectangle with all of these in it. */
function around(rects: readonly Rect[]): Rect {
	const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
	return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y };
}

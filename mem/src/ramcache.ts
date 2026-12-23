// SPDX-License-Identifier: 0BSD
// A cache of equal slots in one resizable ArrayBuffer. The buffer grows with
// use, up to its limit, and shrinks to nothing when the owner calls
// shrink(). Chromium gives the pages of a buffer that got smaller back to the
// system at once, which it does not do for a wasm memory.

export class RamCache {
	readonly slotBytes: number;
	readonly maxSlots: number;
	#buf: ArrayBuffer;
	/** Key -> slot, the least recently used key first. */
	#slots = new Map<number, number>();
	#free: number[] = [];
	#used = 0;
	/** Keys that a fetch fills now: they are not evicted. */
	#pinned = new Set<number>();

	constructor(slotBytes: number, maxBytes: number) {
		this.slotBytes = slotBytes;
		this.maxSlots = Math.max(1, Math.floor(maxBytes / slotBytes));
		this.#buf = new ArrayBuffer(0, { maxByteLength: this.maxSlots * slotBytes });
	}

	/** Bytes of RAM that the buffer has now. */
	get bytes(): number {
		return this.#buf.byteLength;
	}

	/** The slot of `key`, now the most recently used one. */
	get(key: number): Uint8Array | undefined {
		const s = this.#slots.get(key);
		if (s === undefined) return undefined;
		this.#slots.delete(key);
		this.#slots.set(key, s);
		return this.#view(s);
	}

	/**
	 * A slot for `key`, with any content. It evicts the least recently used
	 * key that is not pinned. Undefined if every slot is pinned.
	 */
	put(key: number, pin = false): Uint8Array | undefined {
		let s = this.#slots.get(key);
		if (s === undefined) s = this.#free.pop();
		if (s === undefined && this.#used < this.maxSlots) {
			s = this.#used++;
			const need = this.#used * this.slotBytes;
			// Grow by a quarter at least, so that a scan does not resize for each slot.
			if (this.#buf.byteLength < need) this.#buf.resize(Math.min(this.#buf.maxByteLength, Math.max(need, Math.ceil(need * 1.25 / this.slotBytes) * this.slotBytes)));
		}
		if (s === undefined) {
			for (const [k, v] of this.#slots) {
				if (this.#pinned.has(k)) continue;
				this.#slots.delete(k);
				s = v;
				break;
			}
		}
		if (s === undefined) return undefined;
		this.#slots.delete(key);
		this.#slots.set(key, s);
		if (pin) this.#pinned.add(key);
		return this.#view(s);
	}

	unpin(key: number): void {
		this.#pinned.delete(key);
	}

	drop(key: number): void {
		const s = this.#slots.get(key);
		this.#pinned.delete(key);
		if (s === undefined) return;
		this.#slots.delete(key);
		this.#free.push(s);
	}

	/** Forget every slot and give the RAM back. Does nothing while a slot is pinned. */
	shrink(): boolean {
		if (this.#pinned.size) return false;
		this.#slots.clear();
		this.#free = [];
		this.#used = 0;
		this.#buf.resize(0);
		return true;
	}

	#view(s: number): Uint8Array {
		return new Uint8Array(this.#buf, s * this.slotBytes, this.slotBytes);
	}
}

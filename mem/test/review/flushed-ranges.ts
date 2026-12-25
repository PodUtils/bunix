// SPDX-License-Identifier: 0BSD
// Keep offsets only. A completed flush covers bytes that no later request touched.
export class FlushedRanges {
	#ranges: { start: number; end: number }[] = [];
	#base = 0;
	#covered: number | null = null;
	#active = 0;

	change(off: number, bytes: number): void {
		this.#active++;
		if (this.#ranges.length === 4096) {
			this.#base += this.#ranges.length;
			this.#ranges = [];
			this.#covered = null;
		}
		this.#ranges.push({ start: off, end: off + bytes });
	}

	settled(): void { this.#active--; }

	beginFlush(): number | null {
		return this.#active ? null : this.#base + this.#ranges.length;
	}

	flushed(start: number | null): void {
		if (start !== null && start >= this.#base) this.#covered = Math.max(start, this.#covered ?? start);
	}

	covers(at: number): boolean {
		if (this.#covered === null) return false;
		for (let i = this.#covered - this.#base; i < this.#ranges.length; i++) {
			const r = this.#ranges[i]!;
			if (r.start <= at && at < r.end) return false;
		}
		return true;
	}
}

// SPDX-License-Identifier: 0BSD
// Tell Linux how many bytes it can still write. The disk keeps a reserve
// because the amount can change before Linux receives the message.

export interface GuestSpaceOptions {
	/** Bytes that the guest can still write. Infinity means no limit. */
	room: () => number;
	/** False means the guest could not take the message. Each try wakes an idle guest. */
	tell: (bytes: number) => Promise<boolean>;
	onState?: (s: "reached" | "ok") => void;
	now?: () => number;
}

const MiB = 1048576;
/** The program in Linux accepts at most 15 digits. */
export const NO_LIMIT = 2 ** 49;
const LITTLE = 32 * MiB;

export class GuestSpace {
	readonly o: GuestSpaceOptions;
	#told: number | null = null;
	#moved = 0;
	#busy: Promise<void> | null = null;
	#again = false;
	#reached = false;

	constructor(o: GuestSpaceOptions) {
		this.o = o;
	}

	/** The guest wrote or discarded this many bytes. */
	moved(bytes: number): void {
		this.#moved += bytes;
		if (this.#told !== null && this.#told < NO_LIMIT && this.#moved >= Math.max(16 * MiB, this.#told / 8)) void this.look();
	}

	/** What the guest was told last: its saved memory has it. Null: nobody knows. */
	get told(): number | null {
		return this.#told;
	}

	/** A new guest that has this number, or null, or a change of the limit: that needs a fresh message. */
	again(told: number | null = null): void {
		this.#told = told;
		this.#again = true;
	}

	/** A periodic check sends nothing if the guest already has the number. */
	look(): Promise<void> {
		return this.#busy ??= this.#run();
	}

	async #run(): Promise<void> {
		try {
			do {
				this.#again = false;
				await this.#look();
			} while (this.#again);
		} finally {
			this.#busy = null;
		}
	}

	async #look(): Promise<void> {
		const room = Math.min(NO_LIMIT, this.o.room()), told = this.#told;
		// A change from or to zero always matters.
		if (told === null || !(room === told || !this.#moved && room && told && Math.abs(room - told) < MiB || room > 4096 * MiB && told > 4096 * MiB && Math.abs(room - told) < room / 20)) {
			const moved = this.#moved;
			if (!await this.o.tell(room) || this.#again) return;
			this.#told = room;
			this.#moved -= moved;
		}
		const reached = this.#told! < LITTLE;
		if (this.#reached === reached) return;
		this.#reached = reached;
		this.o.onState?.(reached ? "reached" : "ok");
	}
}

// SPDX-License-Identifier: 0BSD
// Tells the guest how much it can still write, so that its programs get "no
// space left" at the limit of the user. The file system of the guest then
// refuses new blocks by itself, and nothing that it accepted is lost.
//
// The number is old when the guest gets it. That is safe as long as the room
// has a margin (disk/src/limit.ts), and the disk is the last guard: at the
// limit it collects garbage, and its writes wait.

export interface GuestSpaceOptions {
	/** Bytes that the guest can still write; Infinity: no limit. */
	room: () => number;
	/** Tell the guest. False: it does not answer now, so this is tried again. Each try wakes a guest that stands still. */
	tell: (bytes: number) => Promise<boolean>;
	onState?: (s: "reached" | "ok") => void;
	now?: () => number;
}

const MiB = 1048576;
/** For "no limit": more than any disk has. The program of the guest takes at most 15 digits. */
export const NO_LIMIT = 2 ** 49;
/** Less room than this is the end for most programs. */
const LITTLE = 32 * MiB;

export class GuestSpace {
	readonly o: GuestSpaceOptions;
	/** The room at the last message, and bytes that the guest wrote or gave back since then. Null: the guest knows nothing yet. */
	#told: number | null = null;
	#moved = 0;
	#busy: Promise<void> | null = null;
	#reached = false;

	constructor(o: GuestSpaceOptions) {
		this.o = o;
	}

	/** The guest wrote or discarded this many bytes. */
	moved(bytes: number): void {
		this.#moved += bytes;
		// Much came since the last message: do not wait for the next look.
		if (this.#told !== null && this.#told < NO_LIMIT && this.#moved >= Math.max(16 * MiB, this.#told / 8)) void this.look();
	}

	/** The guest is a new one, or one that knows an old number: tell it again. */
	again(): void {
		this.#told = null;
	}

	/** Call it each second. It asks the guest for nothing if nothing changed. */
	look(): Promise<void> {
		return this.#busy ??= this.#look().finally(() => { this.#busy = null; });
	}

	async #look(): Promise<void> {
		const room = Math.min(NO_LIMIT, this.o.room()), told = this.#told;
		// A full number, and a change that no program sees.
		// From 0, or to 0, is always news.
		if (told !== null && (room === told || !this.#moved && room && told && Math.abs(room - told) < MiB || room > 4096 * MiB && told > 4096 * MiB && Math.abs(room - told) < room / 20)) return;
		const moved = this.#moved;
		if (!await this.o.tell(room)) return;
		this.#told = room;
		this.#moved -= moved;
		if (this.#reached === room < LITTLE) return;
		this.#reached = room < LITTLE;
		this.o.onState?.(this.#reached ? "reached" : "ok");
	}
}

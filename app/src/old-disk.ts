// SPDX-License-Identifier: 0BSD
// The disk of another machine, for a new one that takes the files of the user
// from it (setup/move.ts). Nothing that the guest writes reaches the drive:
// the file system can put itself in order after a Linux that only sleeps, and
// that stays in memory. Until open is true, the disk has only zeros: both
// disks have the same label, and Linux must not start from the wrong one.

import type { SegDisk } from "../../disk/src/disk.ts";
import { openDisk } from "../../disk/src/home.ts";
import { diskHome } from "../../disk/src/place.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { HostDisk } from "../../mem/src/vm.ts";
import { diskRef, type MachineId } from "./machines.ts";

const BLOCK = 4096;
/** Putting a file system in order writes some MiB. More than this is another program that writes here. */
const MOST = 256 * 2 ** 20 / BLOCK;

export class OldDisk implements HostDisk {
	readonly readOnly = false;
	open = false;
	readonly #disk: Pick<SegDisk, "size" | "read" | "close">;
	/** What the guest wrote, by the number of the block. */
	readonly #written = new Map<number, Uint8Array>();

	constructor(disk: Pick<SegDisk, "size" | "read" | "close">) {
		this.#disk = disk;
	}

	static async of(id: MachineId): Promise<OldDisk> {
		const ref = diskRef(id), { disk } = await openDisk(await diskHome(ref, { create: false }), { ...ref, create: false, size: 0 });
		return new OldDisk(disk);
	}

	get size(): number {
		return this.#disk.size;
	}

	async read(off: number, views: Uint8Array[]): Promise<void> {
		if (!this.open) return void views.forEach((v) => v.fill(0));
		await this.#disk.read(off, views);
		for (const v of views) {
			this.#each(off, v.length, (block, from, at, n) => {
				const own = this.#written.get(block);
				if (own) v.set(own.subarray(from, from + n), at);
			});
			off += v.length;
		}
	}

	async write(off: number, views: Uint8Array[]): Promise<void> {
		if (!this.open) throw new CodedError("disk-failed", "nobody opened the old disk");
		for (const v of views) {
			const parts: [number, number, number, number][] = [];
			this.#each(off, v.length, (...p) => parts.push(p));
			for (const [block, from, at, n] of parts) {
				let own = this.#written.get(block);
				if (!own) {
					if (this.#written.size >= MOST) throw new CodedError("disk-failed", "too much was written to the old disk");
					own = new Uint8Array(BLOCK);
					if (n < BLOCK) await this.#disk.read(block * BLOCK, [own]);
					this.#written.set(block, own);
				}
				own.set(v.subarray(at, at + n), from);
			}
			off += v.length;
		}
	}

	flush(): void {}

	close(): void {
		this.#disk.close();
	}

	/** The blocks of a range: which one, where in it, where in the range, and how many bytes. */
	#each(off: number, length: number, fn: (block: number, from: number, at: number, n: number) => void): void {
		for (let at = 0; at < length;) {
			const from = (off + at) % BLOCK, n = Math.min(BLOCK - from, length - at);
			fn(Math.floor((off + at) / BLOCK), from, at, n);
			at += n;
		}
	}
}

// SPDX-License-Identifier: 0BSD
// The record of the machine of one session. Its changes go one after the
// other, and none begins after the session has ended: then another tab can
// have the machine, or its files are being deleted.

import { CodedError } from "../../mem/src/codes.ts";
import type { MachineRecord, Machines } from "./machines.ts";
import { digestOf, onImage, type Release } from "./release.ts";

export class RecordKeeper {
	now: MachineRecord;
	#last: Promise<unknown> = Promise.resolve();
	#over = false;

	constructor(now: MachineRecord) {
		this.now = now;
	}

	/** `fn` changes the record in the storage and gives the new one; null: it did not change. The result says if it changed. */
	change(fn: (r: MachineRecord) => Promise<MachineRecord | null>): Promise<boolean> {
		const p = this.#last.then(async () => {
			this.check();
			const r = await fn(this.now);
			if (r) this.now = r;
			return r !== null;
		});
		this.#last = p.catch(() => {});
		return p;
	}

	/** Try the kernel and the scripts of `newest` at the next start. The image of the machine stays. Null: it has them, or it did not start with them before. */
	async renew(newest: Release, now: Release, machines: Machines, hold: <T>(fn: () => Promise<T>) => Promise<T>): Promise<Release | null> {
		const next = onImage(newest, now, this.now.system, this.now.features), name = await digestOf(new TextEncoder().encode(JSON.stringify(next)));
		return await this.change(async (r) => name === r.release || name === r.refused ? null : hold(() => {
			this.check();
			return machines.tryRelease(r, next);
		})) ? next : null;
	}

	/** Throws after the end. A change that waits for something calls it again before it writes. */
	check(): void {
		if (this.#over) throw new CodedError("state", "the session has ended");
	}

	/** No change begins any more. It resolves when the last one is done. */
	async end(): Promise<void> {
		this.#over = true;
		await this.#last;
	}
}

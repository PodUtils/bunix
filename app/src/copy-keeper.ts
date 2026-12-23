// SPDX-License-Identifier: 0BSD
// When the copy in a folder of the user is brought up to date: after the
// guest wrote and then was quiet for a while, and in a long work each some
// minutes. Between two updates is always some time, because a drive has the
// files of an update only some seconds after it (disk/src/folder-copy.ts).

export interface CopyTimes {
	/** No write for this long. */
	quiet: number;
	/** Between two updates. */
	least: number;
	/** Do not wait longer for a quiet guest. */
	most: number;
	/** After an error. */
	retry: number;
}
export const COPY_TIMES: CopyTimes = { quiet: 20_000, least: 60_000, most: 10 * 60_000, retry: 60_000 };

export class CopyKeeper {
	readonly #times: CopyTimes;
	readonly #run: () => Promise<boolean | void>;
	/** Counts the writes of the guest. */
	readonly #writes: () => number;
	readonly #now: () => number;
	#copied = -1;
	#seen = -1;
	#quietSince = 0;
	#dirtySince = 0;
	#last = -Infinity;
	#failed = -Infinity;
	#busy = false;
	#queue: Promise<void> = Promise.resolve();
	/** Counts the updates that began. */
	#runs = 0;

	/** `run` gives true if it wants to run once more, some time later. */
	constructor(run: () => Promise<boolean | void>, writes: () => number, times: Partial<CopyTimes> = {}, now: () => number = () => performance.now()) {
		this.#run = run;
		this.#writes = writes;
		this.#times = { ...COPY_TIMES, ...times };
		this.#now = now;
	}

	/** The updates that were asked for so far have ended, well or not. */
	get ended(): Promise<void> {
		return this.#queue;
	}

	/** Look if it is time. Call it each second. */
	look(): void {
		const now = this.#now(), n = this.#writes(), t = this.#times;
		if (n !== this.#seen) {
			this.#seen = n;
			this.#quietSince = now;
		}
		if (n === this.#copied) {
			this.#dirtySince = 0;
			return;
		}
		this.#dirtySince ||= now;
		if (this.#busy || now - this.#last < t.least || now - this.#failed < t.retry) return;
		if (now - this.#quietSince >= t.quiet || now - this.#dirtySince >= t.most) void this.now().catch(() => {});
	}

	/**
	 * Bring it up to date now, one after the other. An update that began after
	 * this call and has all that was written is enough. Without new writes it
	 * still runs: the files in the folder are read and compared.
	 */
	now(): Promise<void> {
		const before = this.#runs, p = this.#queue.then(async () => {
			const n = this.#writes();
			if (this.#runs > before && n === this.#copied) return;
			this.#runs++;
			this.#busy = true;
			try {
				this.#copied = await this.#run() ? -1 : n;
				this.#dirtySince = 0;
				this.#last = this.#now();
			} catch (e) {
				this.#copied = -1;
				this.#failed = this.#now();
				throw e;
			} finally {
				this.#busy = false;
			}
		});
		this.#queue = p.catch(() => {});
		return p;
	}
}

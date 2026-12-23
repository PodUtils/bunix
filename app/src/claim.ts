// SPDX-License-Identifier: 0BSD
// One tab has the machine. A Web Lock says which one: the browser frees it
// when the tab ends, also after a crash. Another tab can ask for the machine;
// the first one then saves it and lets go. A tab that does not answer (the
// browser froze it) loses the lock.

/** A tab that works answers at once. */
const ANSWER_MS = 1500;
/** Saving can take long on a slow disk. */
const SAVE_MS = 90_000;

/** `force`: the lock is taken. The worker of the kernel hears it too, also when its page stands still (vm-worker.ts). */
export type Word = { t: "ask" } | { t: "wait"; from: string } | { t: "force" };

export class Claim {
	#free!: () => void;
	#channel: BroadcastChannel;
	#lost: () => void;

	/** `name`: the lock and the channel of one machine (machines.ts, lockName). */
	private constructor(name: string, onAsk: () => Promise<void>, onLost: () => void) {
		this.#channel = new BroadcastChannel(name);
		this.#lost = onLost;
		let asked = false;
		const from = crypto.randomUUID();
		this.#channel.onmessage = async ({ data }: MessageEvent<Word>) => {
			if (data.t !== "ask") return;
			this.#channel.postMessage({ t: "wait", from } satisfies Word);
			if (asked) return;
			asked = true;
			await onAsk().catch(() => {});
			this.release();
		};
	}

	static #hold(name: string, o: LockOptions, onAsk: () => Promise<void>, onLost: () => void): Promise<Claim | null> {
		return new Promise((resolve, reject) => {
			let claim: Claim | null = null;
			navigator.locks.request(name, o, (lock) => {
				if (!lock) return resolve(null);
				return new Promise<void>((free) => {
					claim = new Claim(name, onAsk, onLost);
					claim.#free = free;
					resolve(claim);
				});
			}).catch((e) => {
				// Another tab took the lock by force.
				if (claim) (claim as Claim).#end();
				reject(e);
			});
		});
	}

	#end(): void {
		this.#channel.close();
		const lost = this.#lost;
		this.#lost = () => {};
		lost();
	}

	/** Null: another tab has the machine. */
	static take(name: string, onAsk: () => Promise<void>, onLost: () => void): Promise<Claim | null> {
		return Claim.#hold(name, { ifAvailable: true }, onAsk, onLost);
	}

	/**
	 * Ask the other tab to save the machine, and wait for it. A tab that does
	 * not answer, or that needs too long after its answer, loses the machine.
	 * Several tabs can wait: the time counts for the tab that has the machine
	 * now, so a new owner is asked first too.
	 */
	static async takeOver(name: string, onAsk: () => Promise<void>, onLost: () => void): Promise<Claim> {
		const c = new BroadcastChannel(name), stop = new AbortController(), ask = () => c.postMessage({ t: "ask" } satisfies Word);
		let owner = "", asking = false, late: ReturnType<typeof setTimeout>;
		const lost = () => stop.abort();
		const again = () => {
			asking = true;
			late = setTimeout(lost, ANSWER_MS);
			ask();
		};
		c.onmessage = ({ data }: MessageEvent<Word>) => {
			// An answer to another tab that waits.
			if (data.t !== "wait" || data.from === owner && !asking) return;
			clearTimeout(late);
			// The same owner had its time; for another one it begins now.
			late = data.from === owner ? setTimeout(lost, 0) : setTimeout(again, SAVE_MS);
			owner = data.from;
			asking = false;
		};
		const got = Claim.#hold(name, { signal: stop.signal }, onAsk, onLost);
		again();
		try {
			return (await got)!;
		} catch {
			const claim = (await Claim.#hold(name, { steal: true }, onAsk, onLost))!;
			c.postMessage({ t: "force" } satisfies Word);
			return claim;
		} finally {
			clearTimeout(late!);
			c.close();
		}
	}

	/** Let another tab have the machine. The files of the machine must be closed. */
	release(): void {
		this.#lost = () => {};
		this.#channel.close();
		this.#free();
	}
}

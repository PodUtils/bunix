// SPDX-License-Identifier: 0BSD
// One tab has the machine. A Web Lock says which one: the browser frees it
// when the tab ends, also after a crash. Another tab can ask for the machine;
// the first one then saves it and lets go. A tab that does not answer (the
// browser froze it) loses the lock.

const LOCK = "bunix-machine";
export const CHANNEL = "bunix-machine";
/** A tab that works answers at once. */
const ANSWER_MS = 1500;
/** Saving can take long on a slow disk. */
const SAVE_MS = 90_000;

/** `force`: the lock is taken. The worker of the kernel hears it too, also when its page stands still (vm-worker.ts). */
type Word = { t: "ask" } | { t: "wait" } | { t: "force" };

export class Claim {
	#free!: () => void;
	#channel = new BroadcastChannel(CHANNEL);
	#lost: () => void;

	private constructor(onAsk: () => Promise<void>, onLost: () => void) {
		this.#lost = onLost;
		let asked = false;
		this.#channel.onmessage = async ({ data }: MessageEvent<Word>) => {
			if (data.t !== "ask") return;
			this.#channel.postMessage({ t: "wait" } satisfies Word);
			if (asked) return;
			asked = true;
			await onAsk().catch(() => {});
			this.release();
		};
	}

	static #hold(o: LockOptions, onAsk: () => Promise<void>, onLost: () => void): Promise<Claim | null> {
		return new Promise((resolve, reject) => {
			let claim: Claim | null = null;
			navigator.locks.request(LOCK, o, (lock) => {
				if (!lock) return resolve(null);
				return new Promise<void>((free) => {
					claim = new Claim(onAsk, onLost);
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
	static take(onAsk: () => Promise<void>, onLost: () => void): Promise<Claim | null> {
		return Claim.#hold({ ifAvailable: true }, onAsk, onLost);
	}

	/** Ask the other tab to save the machine, and wait for it. */
	static async takeOver(onAsk: () => Promise<void>, onLost: () => void): Promise<Claim> {
		const c = new BroadcastChannel(CHANNEL), stop = new AbortController();
		let late = setTimeout(() => stop.abort(), ANSWER_MS);
		c.onmessage = ({ data }: MessageEvent<Word>) => {
			if (data.t !== "wait") return;
			clearTimeout(late);
			late = setTimeout(() => stop.abort(), SAVE_MS);
		};
		const got = Claim.#hold({ signal: stop.signal }, onAsk, onLost);
		c.postMessage({ t: "ask" } satisfies Word);
		try {
			return (await got)!;
		} catch {
			const claim = (await Claim.#hold({ steal: true }, onAsk, onLost))!;
			c.postMessage({ t: "force" } satisfies Word);
			return claim;
		} finally {
			clearTimeout(late);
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

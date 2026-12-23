// SPDX-License-Identifier: 0BSD
// One tab has the machine. A Web Lock says which one: the browser frees it
// when the tab ends, also after a crash. Another tab can ask for the machine;
// the first one then saves it and lets go. If it cannot save it, it says so
// and keeps it: only the user can decide to lose the programs that run. A tab
// that does not answer (the browser froze it) loses the lock.
//
// A second lock is for the files. Each tab that has the machine shares it,
// and who deletes the files has it alone. Nobody takes this one by force, so
// a tab that was frozen while it deleted a machine cannot go on later in the
// files of the next owner.

import { CodedError, faultOf, type Code } from "../../mem/src/codes.ts";

/** A tab that works answers at once. */
const ANSWER_MS = 1500;
/** Saving can take long on a slow disk. */
const SAVE_MS = 90_000;

/**
 * `ask`: `n` is the number of the question, and `lose` allows the end of the
 * programs. `no`: the machine stays where it is. `force`: the lock is taken.
 * The worker of the kernel hears it too, also when its page stands still
 * (vm-worker.ts).
 */
export type Word = { t: "ask"; n: number; lose: boolean } | { t: "wait" } | { t: "no"; n: number; why: Code } | { t: "force" };

/** The other tab keeps the machine, because it could not save it. */
export class KeptError extends CodedError {}

/** `lose`: the machine goes to the other tab also when it cannot be saved. If this rejects, the machine stays here. */
export type OnAsk = (lose: boolean) => Promise<void>;

const filesOf = (name: string): string => `files ${name}`;

/** Run `work` if no tab has the files of the machine open, and let no tab open them until it is done. False: a tab has them. */
export function alone(name: string, work: () => Promise<void>): Promise<boolean> {
	return navigator.locks.request(filesOf(name), { ifAvailable: true }, async (l) => {
		if (l) await work();
		return l !== null;
	}) as Promise<boolean>;
}

export class Claim {
	readonly #name: string;
	#free!: () => void;
	#channel: BroadcastChannel;
	#lost: () => void;
	#over = new AbortController();
	#asked: Promise<void> = Promise.resolve();
	/** Close the files for this tab. It resolves when the lock is free. */
	#close: () => Promise<void> = async () => {};

	/** `name`: the lock and the channel of one machine (machines.ts, lockName). */
	private constructor(name: string, onAsk: OnAsk, onLost: () => void) {
		this.#name = name;
		this.#channel = new BroadcastChannel(name);
		this.#lost = onLost;
		this.#channel.onmessage = ({ data }: MessageEvent<Word>) => {
			if (data.t !== "ask") return;
			this.#channel.postMessage({ t: "wait" } satisfies Word);
			this.#asked = this.#asked.then(async () => {
				if (!this.held) return;
				try {
					await onAsk(data.lose);
				} catch (e) {
					if (this.held) this.#channel.postMessage({ t: "no", n: data.n, why: faultOf(e).code } satisfies Word);
					return;
				}
				this.release();
			});
		};
	}

	/** This tab still has the machine. */
	get held(): boolean {
		return !this.#over.signal.aborted;
	}

	static #hold(name: string, o: LockOptions, onAsk: OnAsk, onLost: () => void): Promise<Claim | null> {
		return new Promise((resolve, reject) => {
			let claim: Claim | null = null;
			navigator.locks.request(name, o, (lock) => {
				if (!lock) return resolve(null);
				return new Promise<void>((free) => {
					const c = claim = new Claim(name, onAsk, onLost);
					c.#free = free;
					// The worker of a tab that stands still closes its files.
					if (o.steal) c.#channel.postMessage({ t: "force" } satisfies Word);
					// A tab that deletes the files of this machine now ends that first.
					c.#open().then(() => resolve(c.held ? c : null), reject);
				});
			}).catch((e) => {
				// Another tab took the lock by force.
				if (claim) (claim as Claim).#end();
				reject(e);
			});
		});
	}

	#open(): Promise<void> {
		return new Promise((resolve, reject) => {
			const all = navigator.locks.request(filesOf(this.#name), { mode: "shared", signal: this.#over.signal }, () => new Promise<void>((free) => {
				this.#close = async () => {
					free();
					await all;
				};
				resolve();
			})) as Promise<void>;
			all.catch((e) => (this.held ? reject(e) : resolve()));
		});
	}

	#end(): void {
		this.#over.abort();
		this.#channel.close();
		const lost = this.#lost;
		this.#lost = () => {};
		lost();
		void this.#close();
	}

	/** Null: another tab has the machine. */
	static take(name: string, onAsk: OnAsk, onLost: () => void): Promise<Claim | null> {
		return Claim.#hold(name, { ifAvailable: true }, onAsk, onLost);
	}

	/**
	 * Ask the other tab to save the machine, and wait for it. It is a KeptError
	 * if that tab cannot save it, and `lose` is not set. A tab that does not
	 * answer, or that needs too long after its answer, loses the machine.
	 * Several tabs can want it: they take turns, so each of them asks the tab
	 * that has the machine then, and never one that had it before. Null: the
	 * next one has it already. The caller also looks at `held`.
	 */
	static takeOver(name: string, onAsk: OnAsk, onLost: () => void, lose = false): Promise<Claim | null> {
		return navigator.locks.request(`turn ${name}`, () => Claim.#ask(name, onAsk, onLost, lose)) as Promise<Claim | null>;
	}

	static async #ask(name: string, onAsk: OnAsk, onLost: () => void, lose: boolean): Promise<Claim | null> {
		const c = new BroadcastChannel(name), stop = new AbortController(), n = Math.random();
		let late = setTimeout(() => stop.abort(), ANSWER_MS), answered = false, kept: KeptError | null = null;
		c.onmessage = ({ data }: MessageEvent<Word>) => {
			if (data.t === "no" && data.n === n) {
				kept = new KeptError(data.why, "the other tab keeps the machine");
				stop.abort();
			}
			if (data.t !== "wait" || answered) return;
			answered = true;
			clearTimeout(late);
			late = setTimeout(() => stop.abort(), SAVE_MS);
		};
		const got = Claim.#hold(name, { signal: stop.signal }, onAsk, onLost);
		c.postMessage({ t: "ask", n, lose } satisfies Word);
		try {
			return await got;
		} catch {
			if (kept) throw kept;
			return await Claim.#hold(name, { steal: true }, onAsk, onLost);
		} finally {
			clearTimeout(late);
			c.close();
		}
	}

	/** Delete files of the machine, whose session has ended. False: another tab, which had the machine before or has it now, still has them open. */
	async alone(work: () => Promise<void>): Promise<boolean> {
		await this.#close();
		const did = await alone(this.#name, work);
		if (!did && this.held) await this.#open();
		return did;
	}

	/** Let another tab have the machine. The files of the machine must be closed. */
	release(): void {
		this.#over.abort();
		this.#lost = () => {};
		this.#channel.close();
		void this.#close();
		this.#free();
	}
}

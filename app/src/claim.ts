// SPDX-License-Identifier: 0BSD
// One tab has the machine. A Web Lock says which one: the browser frees it
// when the tab ends, also after a crash. Another tab can ask for the machine;
// the first one then saves it and lets go. It keeps the machine if it cannot
// save it, or if it does not answer (the browser froze it, or its drive is
// slow). Only the user can decide to end the programs that run there: then the
// other tab takes the lock by force.
//
// A second lock is for the files. Each tab that has the machine shares it,
// and who deletes the files has it alone. Nobody takes this one by force. A
// tab that stood still learns of its loss later than it goes on, so before it
// deletes or writes something it asks who has the lock of the machine.

import { CodedError, faultOf, type Code } from "../../mem/src/codes.ts";

/** A tab that works answers at once. */
const ANSWER_MS = 1500;
/** Saving can take long on a slow disk. When the user allows the end of the programs, it has less time. */
const SAVE_MS = 90_000, LOSE_MS = 15_000;
/** The wait for a tab that changes or deletes the files at this moment. Longer: it stands still. */
export const FILES_MS = 20_000;

/**
 * `want`: a question with the number `n`. `take`: the same, and the user allows
 * the end of the programs. `no`: the machine stays where it is. `force`: the lock
 * is taken. The worker of the kernel hears it too, also when its page stands still
 * (vm-worker.ts).
 */
export type Word = { t: "want" | "take"; n: number } | { t: "wait" } | { t: "no"; n: number; why: Code } | { t: "force" };

/** The other tab keeps the machine: it could not save it, or (`code` is null) it does not answer. */
export class KeptError extends Error {
	readonly code: Code | null;
	constructor(code: Code | null) {
		super(code ?? "the other tab does not answer");
		this.name = "KeptError";
		this.code = code;
	}
}

/** `lose`: the machine goes to the other tab also when it cannot be saved. If this rejects, the machine stays here. */
export type OnAsk = (lose: boolean) => Promise<void>;

const filesOf = (name: string): string => `files ${name}`;

/** The name of this tab in the list of all locks. */
let me: Promise<string> | null = null;
const client = (): Promise<string> => me ??= (async () => {
	const name = `tab ${Math.random()}`;
	return await navigator.locks.request(name, async () => (await navigator.locks.query()).held!.find((l) => l.name === name)!.clientId!) as string;
})();

/** This tab has the lock at this moment, and no other tab took it by force. */
export async function holds(name: string): Promise<boolean> {
	const id = await client();
	return (await navigator.locks.query()).held!.some((l) => l.name === name && l.clientId === id);
}

/** Run `work` if no tab has the files of the machine open, and let no tab open them until it is done. The caller has the lock of the machine. False: another tab has the files, or it took the lock. */
export function alone(name: string, work: () => Promise<void>): Promise<boolean> {
	return navigator.locks.request(filesOf(name), { ifAvailable: true }, async (l) => {
		if (!l || !(await holds(name))) return false;
		await work();
		return true;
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
			if (data.t !== "take" && data.t !== "want") return;
			this.#channel.postMessage({ t: "wait" } satisfies Word);
			const answer = async () => {
				if (!this.held) return;
				try {
					await onAsk(data.t === "take");
				} catch (e) {
					if (this.held) this.#channel.postMessage({ t: "no", n: data.n, why: faultOf(e).code } satisfies Word);
					return;
				}
				this.release();
			};
			// A save that does not end must not hold up the user who knows that it is lost.
			if (data.t === "take") void answer();
			else this.#asked = this.#asked.then(answer);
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
					c.#open().then(() => resolve(c.held ? c : null), (e) => {
						c.release();
						reject(e);
					});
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
			const late = AbortSignal.timeout(FILES_MS), signal = AbortSignal.any([this.#over.signal, late]);
			const all = navigator.locks.request(filesOf(this.#name), { mode: "shared", signal }, () => new Promise<void>((free) => {
				this.#close = async () => {
					free();
					await all;
				};
				resolve();
			})) as Promise<void>;
			all.catch((e) => (this.held ? reject(late.aborted ? new CodedError("disk-in-use", "another tab deletes this machine, or stands still") : e) : resolve()));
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
	 * if that tab cannot save it or does not answer. `lose`: the user knows that
	 * its programs end, and then the machine comes in any case.
	 * Several tabs can want it: they take turns, so each of them asks the tab
	 * that has the machine then, and never one that had it before. Null: the
	 * next one has it already. The caller also looks at `held`.
	 */
	static async takeOver(name: string, onAsk: OnAsk, onLost: () => void, lose = false): Promise<Claim | null> {
		let mine: Promise<Claim | null> | null = null;
		const turn = `turn ${name}`, work = async () => { await (mine = Claim.#ask(name, onAsk, onLost, lose)); }, late = AbortSignal.timeout(lose ? ANSWER_MS : SAVE_MS + ANSWER_MS);
		// Another tab can take the turn by force. What this one has begun goes on.
		await navigator.locks.request(turn, { signal: late }, work).catch(async (e) => {
			if (mine) return;
			if (!late.aborted) throw e;
			// The tab whose turn it is stands still.
			if (!lose) throw new KeptError(null);
			await navigator.locks.request(turn, { steal: true }, work).catch((x) => { if (!mine) throw x; });
		});
		return mine;
	}

	static async #ask(name: string, onAsk: OnAsk, onLost: () => void, lose: boolean): Promise<Claim | null> {
		const c = new BroadcastChannel(name), stop = new AbortController(), n = Math.random();
		let kept = new KeptError(null), late = setTimeout(() => stop.abort(), ANSWER_MS), answered = false;
		c.onmessage = ({ data }: MessageEvent<Word>) => {
			if (data.t === "no" && data.n === n) {
				kept = new KeptError(data.why);
				stop.abort();
			}
			if (data.t !== "wait" || answered) return;
			answered = true;
			clearTimeout(late);
			late = setTimeout(() => stop.abort(), lose ? LOSE_MS : SAVE_MS);
		};
		const got = Claim.#hold(name, { signal: stop.signal }, onAsk, onLost);
		c.postMessage({ t: lose ? "take" : "want", n } satisfies Word);
		try {
			return await got;
		} catch (e) {
			if (!stop.signal.aborted) throw e;
			// The yes of the user was for the tab that had the machine then. A tab that stood still in its turn lost the turn.
			if (!lose || !(await holds(`turn ${name}`))) throw kept;
			return await Claim.#hold(name, { steal: true }, onAsk, onLost);
		} finally {
			clearTimeout(late);
			c.close();
		}
	}

	/** Delete files of the machine, whose session has ended. False: another tab, which had the machine before or has it now, still has them open. */
	async alone(work: () => Promise<void>): Promise<boolean> {
		await this.#close();
		let did = false;
		try {
			return did = await alone(this.#name, work);
		} finally {
			// This tab still has the machine, so nobody else deletes it.
			if (!did && this.held) await this.#open();
		}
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

const TAB = "bunix.machine";

/** This tab has machine `id`. */
export function keepForTab(id: string): void {
	try {
		sessionStorage.setItem(TAB, id);
	} catch {}
}

/**
 * The machine that this tab had before somebody loaded it again, or before
 * the browser opened it again after a crash. A visit from an address or a
 * bookmark is a new one, and with several machines the user chooses.
 */
export function lastOfTab(): string | null {
	try {
		return (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type === "navigate" ? null : sessionStorage.getItem(TAB);
	} catch {
		return null;
	}
}

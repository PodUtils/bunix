// SPDX-License-Identifier: 0BSD
// Runs a setup from the state that its record names to the end. It knows no
// page and no browser: Work does the steps, View shows them. Each state can
// be entered again, because its work does only what is missing. The record is
// written before the next state begins, never before a state has ended.

import { CodedError, faultOf, type Code, type Fault } from "../../../mem/src/codes.ts";
import type { Estimate } from "./estimate.ts";
import { before, type SetupRecord, type State } from "./state.ts";

export interface Work {
	/** Get all parts that are not here. `on`: bytes that are here, and all bytes. */
	load(on: (done: number, all: number) => void, stop: AbortSignal): Promise<void>;
	/** Start Linux if it does not run, and wait until it has answered. */
	start(stop: AbortSignal): Promise<void>;
	settings(): Promise<void>;
	/** Install one feature, or finish what a cut left. The result is the versions of its packages. */
	install(id: string, on: (part: number) => void): Promise<string[]>;
	/** What the user chose works: the home can be written, the packages are whole, these features start. */
	check(features: string[]): Promise<void>;
	/** Save Linux so that the next visit goes on from it, and close it. */
	save(): Promise<void>;
	/** Open it again as a next visit does. False: it started from its disk, not from the saved memory. */
	reopen(): Promise<boolean>;
	/** Write the record. It is on the drive when this resolves. */
	keep(s: SetupRecord): Promise<void>;
}

/** Why setup waits, and what the user can do. "wait": it goes on by itself. */
export type Answer = "again" | "skip";
export interface View {
	state(s: State): void;
	bytes(done: number, all: number, rate: number | null): void;
	feature(id: string, n: number, all: number): void;
	total(part: number, left: number | null): void;
	/** Setup goes on by itself later. Null: it goes on now. */
	waits(why: Fault | null): void;
	/** Setup needs the user. `feature`: it can go on without this one. */
	ask(why: Fault, feature: string | null): Promise<Answer>;
	log(line: string): void;
}

/** Faults that pass without the user: the line, or a server. */
const PASSES: Code[] = ["content-offline", "content-missing", "content-damaged"];
/** Times that a state is tried again before the user is asked. */
const TRIES = 3;
/** Saves until the next visit goes on from the saved memory. After them, a start from the disk is good enough. */
const SAVES = 3;

export interface RunnerOptions {
	work: Work;
	view: View;
	estimate: Estimate;
	record: SetupRecord;
	stop: AbortSignal;
	/** Resolves when the line may be back: after the event "online", or after `ms`. */
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
}

export class Runner {
	readonly o: RunnerOptions;
	record: SetupRecord;
	/** Whether the last start went on from the saved memory. */
	resumed = false;
	/** The state whose work goes on now, for the time that is left. */
	#part = 0;

	constructor(o: RunnerOptions) {
		this.o = o;
		this.record = o.record;
	}

	async #keep(x: Partial<SetupRecord>): Promise<void> {
		this.record = { ...this.record, ...x };
		await this.o.work.keep(this.record);
	}

	#show(part = this.#part): void {
		this.#part = part;
		const { estimate: e, view } = this.o;
		view.total(e.part(this.record, part), e.left(this.record, part));
	}

	/** The state is "ready" when this resolves. It rejects only when `stop` is aborted. */
	async run(): Promise<void> {
		const { view, stop } = this.o;
		while (this.record.state !== "ready") {
			stop.throwIfAborted();
			const { state } = this.record;
			view.state(state);
			this.#show(0);
			const next = await this.#patient(() => this.#step(state), null);
			await this.#patient(() => this.#keep({ state: next! }), null);
		}
		view.state("ready");
		this.#show(1);
	}

	/**
	 * Do a piece of work until it is done. What passes by itself is waited
	 * for. Other faults are tried again, and then the user decides. Null: the
	 * user goes on without `feature`.
	 */
	async #patient<T>(fn: () => Promise<T>, feature: string | null): Promise<T | null> {
		const { view, stop, pause } = this.o;
		for (let tries = 1, waits = 0; ; ) {
			try {
				const r = await fn();
				view.waits(null);
				return r;
			} catch (e) {
				stop.throwIfAborted();
				const f = faultOf(e);
				view.log(`setup: ${this.record.state}${feature ? ` ${feature}` : ""}: ${f.code}: ${f.detail}`);
				if (PASSES.includes(f.code)) {
					view.waits(f);
					await pause(Math.min(60_000, 2000 * 2 ** waits++), stop);
					continue;
				}
				// A full drive does not get better by itself.
				if (f.code !== "disk-full" && tries++ < TRIES) {
					await pause(1000, stop);
					continue;
				}
				view.waits(null);
				if (await view.ask(f, feature) === "skip" && feature) return null;
				tries = 1;
				waits = 0;
			}
		}
	}

	/** The work of one state. The result is the next one. */
	async #step(state: State): Promise<State> {
		const { work, view, estimate, stop } = this.o, { recipe } = this.record;
		// After a closed tab, a later state first needs Linux itself.
		if (!before(state, "settings") && state !== "reopening") await work.start(stop);
		switch (state) {
			case "chosen":
				return "loading";
			case "loading": {
				let shown = -1;
				await work.load((done, all) => {
					estimate.loaded(done, all);
					this.record = { ...this.record, loaded: { done, all } };
					view.bytes(done, all, estimate.rate);
					this.#show(all ? done / all : 1);
					// The number of the page "Setup is paused": now and then is enough.
					const p = Math.floor(20 * done / (all || 1));
					if (p !== shown) void work.keep(this.record).catch(() => {});
					shown = p;
				}, stop);
				return "starting";
			}
			case "starting": {
				const end = estimate.begin("starting");
				await work.start(stop);
				end();
				return "settings";
			}
			case "settings":
				await work.settings();
				return "features";
			case "features":
				await this.#features();
				return "checking";
			case "checking":
				await work.check(recipe.features.filter((id) => !this.record.left.includes(id)));
				return "saving";
			case "saving":
				await work.save();
				return "reopening";
			case "reopening":
				for (let i = 1; !(this.resumed = await work.reopen()) && i < SAVES; i++) {
					view.log(`setup: the saved memory was not used, save ${i} of ${SAVES}`);
					await work.save();
				}
				return "ready";
			case "ready":
				return "ready";
		}
	}

	async #features(): Promise<void> {
		const { work, view, estimate } = this.o, all = this.record.recipe.features;
		for (const [i, id] of all.entries()) {
			if (this.record.done[id] || this.record.left.includes(id)) continue;
			view.feature(id, i + 1, all.length);
			this.#show(0);
			const end = estimate.begin(id);
			const versions = await this.#patient(async () => {
				await work.start(this.o.stop);
				return work.install(id, (p) => this.#show(p));
			}, id);
			end();
			// Written at once: a cut after this does not install it again.
			await this.#keep(versions ? { done: { ...this.record.done, [id]: versions } } : { left: [...this.record.left, id] });
		}
	}
}

export const stopped = (): CodedError => new CodedError("save-cancelled", "the user stopped the setup");

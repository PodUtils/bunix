// SPDX-License-Identifier: 0BSD
// Runs a setup from the state that its record names to the end. It knows no
// page and no browser: Work does the steps, View shows them. The record is
// written before the next state begins, never before a state has ended.

import { CodedError, faultOf } from "../../../mem/src/codes.ts";
import type { Estimate } from "./estimate.ts";
import { patiently, type Asks } from "./patient.ts";
import { before, checks, type SetupRecord, type State } from "./state.ts";

export interface Work {
	/** Get what the first start needs and is not here. `on`: bytes that are here, and all of these bytes. */
	load(on: (done: number, all: number) => void, stop: AbortSignal): Promise<void>;
	/** The features that setup can go on without after this fault of load(). leave() makes a new plan without them, and ends this run: it rejects with Replanned. */
	optional?(e: unknown): string[];
	leave?(features: string[]): Promise<never>;
	/** Start Linux if it does not run, and wait until it has answered. */
	start(stop: AbortSignal): Promise<void>;
	/** A setting that Linux refuses makes it reject. */
	settings(): Promise<void>;
	/** Install one feature, or finish what a cut left. The result is the versions of its packages. */
	install(id: string, on: (part: number) => void): Promise<string[]>;
	/** An upgrade: take the files of the user from the old Linux. The result: the programs that the user installed there by hand. */
	files?(on: (part: number) => void): Promise<string[]>;
	installPackage?(name: string): Promise<void>;
	command?(line: string): Promise<void>;
	/** Linux starts once more from its disk, its home can be written, and its packages are whole. */
	check(): Promise<void>;
	/** This feature works. */
	try(id: string): Promise<void>;
	/** Save Linux so that the next visit goes on from it, and close it. */
	save(): Promise<void>;
	/** Open it again as a next visit does. False: it started from its disk, not from the saved memory. */
	reopen(): Promise<boolean>;
	/**
	 * Write the record. It is on the drive when this resolves. The state "ready"
	 * is the last write: it makes the machine ready and takes the setup away, both at once.
	 */
	keep(s: SetupRecord): Promise<void>;
}

export interface View extends Asks {
	state(s: State): void;
	bytes(done: number, all: number, rate: number | null): void;
	feature(id: string, n: number, all: number): void;
	item?(state: "packages" | "commands", value: string, n: number, all: number): void;
	total(part: number, left: number | null): void;
}

/** Saves until the next visit goes on from the saved memory. After them, a start from the disk is good enough. */
const SAVES = 3;

export interface RunnerOptions {
	work: Work;
	view: View;
	estimate: Estimate;
	record: SetupRecord;
	stop: AbortSignal;
	/** The features that a feature needs. */
	needs?: (id: string) => string[];
	/** Resolves when the line may be back: after the event "online", or after `ms`. */
	pause: (ms: number, stop: AbortSignal) => Promise<void>;
}

export class Runner {
	readonly o: RunnerOptions;
	record: SetupRecord;
	/** Whether the last start went on from the saved memory. */
	resumed = false;
	/** How much of the present state is done, and the most that the bar has shown. */
	#part = 0;
	#shown = 0;
	/** Later writes wait for the last byte count, so that it cannot overwrite a newer state. */
	#counting: Promise<void> | null = null;

	constructor(o: RunnerOptions) {
		this.o = o;
		this.record = o.record;
	}

	async #keep(x: Partial<SetupRecord>): Promise<void> {
		await this.#counting;
		// Whoever stopped this setup can have given the machine to another tab.
		this.o.stop.throwIfAborted();
		const next = { ...this.record, ...x };
		await this.o.work.keep(next);
		this.record = next;
	}

	/** Write how much is here. A write that is still on its way is enough, and one that fails does no harm. */
	#count(): void {
		if (this.o.stop.aborted) return;
		const write = async () => this.o.work.keep(this.record);
		this.#counting ??= write().catch(() => {}).finally(() => (this.#counting = null));
	}

	#show(part = this.#part): void {
		this.#part = part;
		const { estimate: e, view } = this.o;
		// A better guess of the time must not pull the bar back.
		this.#shown = Math.max(this.#shown, e.part(this.record, part));
		view.total(this.#shown, e.left(this.record, part));
	}

	/** The state is "ready" when this resolves. It rejects only when `stop` is aborted. */
	async run(): Promise<void> {
		const { view, stop } = this.o;
		try {
			while (this.record.state !== "ready") {
				stop.throwIfAborted();
				let gone: string[] = [];
				const { state } = this.record;
				view.state(state);
				const { done, all } = this.record.loaded;
				// What an earlier visit has loaded is there from the first picture on.
				this.#show(state === "loading" && all ? done / all : 0);
				const next = state === "packages" || state === "commands" ? await this.#items(state)
					: await this.#patient(() => this.#step(state), state === "settings" ? "settings" : state === "loading" ? (e) => (gone = this.o.work.optional?.(e) ?? []).join("+") || null : null);
				// The programs whose files do not come. The disk is not made yet, so the plan can change.
				if (!next && state === "loading") return await this.o.work.leave!(gone);
				await this.#patient(() => this.#keep({ state: next ?? "features" }), null);
			}
		} finally {
			await this.#counting;
		}
		view.state("ready");
		view.total(1, 0);
	}

	#patient<T>(fn: () => Promise<T>, without: Parameters<typeof patiently>[2]): Promise<T | null> {
		const { state } = this.record;
		return patiently({ ...this.o, what: state, tested: state === "checking" }, fn, without);
	}

	/** The work of one state. The result is the next one. */
	async #step(state: Exclude<State, "packages" | "commands">): Promise<State> {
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
					if (p !== shown) this.#count();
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
				return this.record.from ? "files" : "features";
			case "files": {
				if (!work.files) throw new Error("setup cannot take files from another machine");
				const names = await work.files((p) => this.#show(p));
				// The programs that the user installed by hand in the old Linux.
				this.record = { ...this.record, recipe: { ...recipe, packages: [...new Set([...recipe.packages ?? [], ...names])] } };
				return "features";
			}
			case "features":
				await this.#features();
				return this.record.recipe.packages?.length ? "packages" : checks(this.record) ? "checking" : recipe.commands?.length ? "commands" : "saving";
			case "checking":
				await work.check();
				for (const id of recipe.features) {
					// One that does not work is a question about that one, and not the end of the setup. It stays installed.
					if (this.record.left.includes(id)) continue;
					const good = await this.#patient(async () => (await work.try(id), true), id), failed = (this.record.failed ?? []).filter((x) => x !== id);
					// The last test counts, also over one of an earlier visit.
					if (!good) await this.#keep({ failed: [...failed, id] });
					else if (failed.length !== (this.record.failed ?? []).length) await this.#keep({ failed });
				}
				return recipe.commands?.length ? "commands" : "saving";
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

	async #items(state: "packages" | "commands"): Promise<State> {
		const { work, view, stop } = this.o, items = this.record.recipe[state] ?? [];
		const key = state === "packages" ? "nextPackage" : "nextCommand";
		for (let i = this.record[key] ?? 0; i < items.length; i++) {
			const value = items[i]!;
			view.item?.(state, value, i + 1, items.length);
			if (state === "packages") {
				if (!work.installPackage) throw new Error("setup cannot install a package");
				await this.#patient(async () => {
					await work.start(stop);
					stop.throwIfAborted();
					await work.installPackage!(value);
				}, null);
			} else await this.#command(value, i + 1);
			await this.#patient(() => this.#keep({ [key]: i + 1 }), null);
			this.#show((i + 1) / items.length);
		}
		return state === "packages" ? "checking" : "saving";
	}

	async #command(line: string, n: number): Promise<void> {
		const { work, view, stop } = this.o;
		if (!work.command) throw new Error("setup cannot run a command");
		for (;;) {
			await this.#patient(() => work.start(stop), null);
			stop.throwIfAborted();
			try {
				await work.command(line);
				return;
			} catch (e) {
				stop.throwIfAborted();
				const fault = faultOf(e);
				view.log(`setup: command ${n}: ${fault.code}: ${fault.detail}`);
				await view.ask(fault, null, "command");
			}
		}
	}

	async #features(): Promise<void> {
		const { work, view, estimate } = this.o, all = this.record.recipe.features;
		for (const [i, id] of all.entries()) {
			if (Object.hasOwn(this.record.done, id) || this.record.left.includes(id)) continue;
			// What it needs was left out, so it cannot work.
			if (this.o.needs?.(id).some((n) => this.record.left.includes(n))) {
				await this.#keep({ left: [...this.record.left, id] });
				continue;
			}
			view.feature(id, i + 1, all.length);
			this.#show(0);
			const end = estimate.begin(id);
			const versions = await this.#patient(async () => {
				await work.start(this.o.stop);
				return work.install(id, (p) => this.#show(p));
			}, id);
			end();
			// Once the guest has answered, retry only the checkpoint.
			const change = versions ? { done: { ...this.record.done, [id]: versions } } : { left: [...this.record.left, id] };
			await this.#patient(() => this.#keep(change), null);
		}
	}
}

/** The setup has another plan now, and begins again with it. */
export class Replanned extends Error {}

export const stopped = (): CodedError => new CodedError("save-cancelled", "the user stopped the setup");

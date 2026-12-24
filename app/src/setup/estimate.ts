// SPDX-License-Identifier: 0BSD
// How long setup still takes. The bytes come from the release, the speed of
// the line from what arrived in the last seconds, and the speed of this PC
// from the work that it has done so far. While the line is not measured,
// nobody knows, and then nobody says a number.

import type { Feature, Release } from "../release.ts";
import { layeredIn } from "../../systems/layers.ts";
import { costOf } from "./catalog.ts";
import { before, checks, type SetupRecord, type State } from "./state.ts";

/** Seconds on the build PC. A setup file's packages and commands have no measured time. */
export const SECONDS = { starting: 12, settings: 8, files: 20, checking: 16, saving: 8, reopening: 6 };
export const BASE_SECONDS = Object.values(SECONDS).reduce((a, b) => a + b, 0) - SECONDS.files;
/** The speed is that of the last seconds. */
const WINDOW_MS = 15_000, ENOUGH_MS = 1500, GUESS = 2e6;

export class Estimate {
	/** Bytes a second. */
	rate: number | null;
	/** How much slower than the PC of the build this one is. */
	slow: number;
	readonly #features: Record<string, Feature>;
	readonly #all: number;
	#seen: { t: number; bytes: number }[] = [];
	readonly #now: () => number;
	/** Work that this PC did, in seconds of the build and in its own. */
	#work = { build: 0, own: 0 };

	constructor(r: Release, recipe: SetupRecord["recipe"], rate: number | null, slow: number, now: () => number = () => performance.now()) {
		this.rate = rate;
		this.slow = slow;
		const system = r.systems[recipe.system]!, covered = layeredIn(system, recipe.features).features;
		this.#features = Object.fromEntries(Object.entries(system.features ?? {}).filter(([id]) => !covered.includes(id)));
		this.#all = costOf(r, recipe).first;
		this.#now = now;
	}

	/** Bytes kept before this visit say nothing about the connection speed. */
	loaded(done: number, _all: number): void {
		const t = this.#now(), s = this.#seen;
		s.push({ t, bytes: done });
		while (s.length > 2 && t - s[1]!.t > WINDOW_MS) s.shift();
		const dt = t - s[0]!.t, bytes = done - s[0]!.bytes;
		if (dt >= ENOUGH_MS) this.rate = bytes > 0 ? bytes / dt * 1000 : this.rate;
	}

	#build(what: State | string): number {
		const f = this.#features[what];
		return f ? f.seconds : SECONDS[what as keyof typeof SECONDS] ?? 0;
	}

	/** Work of this kind begins. Call the result at its end. */
	begin(what: State | string): () => void {
		const t = this.#now(), build = this.#build(what);
		return () => {
			if (!build) return;
			this.#work.build += build;
			this.#work.own += (this.#now() - t) / 1000;
			if (this.#work.build >= 10) this.slow = Math.min(20, Math.max(0.3, this.#work.own / this.#work.build));
		};
	}

	/** Seconds of all, and of what is done. `part`: how much of the present step is done, 0 to 1. */
	#sum(r: SetupRecord, part: number, rate: number): { all: number; done: number; bytes: number } {
		let all = 0, done = 0, bytes = 0, now = false;
		const add = (s: number, is: "done" | "now" | "next") => {
			all += s;
			done += is === "done" ? s : is === "now" ? s * Math.min(1, part) : 0;
		};
		add(this.#all / rate, before("loading", r.state) ? "done" : r.state === "loading" ? "now" : "next");
		for (const s of Object.keys(SECONDS) as (keyof typeof SECONDS)[]) if (s === "checking" ? checks(r) : s !== "files" || r.from) add(SECONDS[s] * this.slow, before(s, r.state) ? "done" : s === r.state ? "now" : "next");
		for (const id of r.recipe.features) {
			const f = this.#features[id];
			if (!f) continue;
			const is: "done" | "now" | "next" = Object.hasOwn(r.done, id) || r.left.includes(id) ? "done" : r.state === "features" && !now ? "now" : "next";
			now ||= is === "now";
			if (is !== "done" && !f.layer) bytes += f.bytes;
			add(f.seconds * this.slow + (f.layer ? 0 : f.bytes / rate), is);
		}
		return { all, done, bytes: bytes + (before("loading", r.state) ? 0 : this.#all) };
	}

	/** How much of all is done, 0 to 1. While the line is not measured, its share of the bar is a guess, and the time is not said. */
	part(r: SetupRecord, part: number): number {
		const s = this.#sum(r, part, this.rate ?? GUESS);
		return s.done / s.all;
	}

	/** Seconds. Null: bytes are still to come, and nobody knows how fast. */
	left(r: SetupRecord, part: number): number | null {
		if ((r.nextPackage ?? 0) < (r.recipe.packages?.length ?? 0) || (r.nextCommand ?? 0) < (r.recipe.commands?.length ?? 0)) return null;
		const s = this.#sum(r, part, this.rate ?? GUESS);
		return this.rate === null && s.bytes ? null : s.all - s.done;
	}
}

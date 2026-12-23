// SPDX-License-Identifier: 0BSD
// The time estimate uses the bytes left, the measured connection speed,
// and the work measured when the release was built.

import type { Feature, Release } from "../release.ts";
import { costOf } from "./catalog.ts";
import { before, type SetupRecord, type State } from "./state.ts";

/** Seconds on the build PC. A setup file's packages and commands have no measured time. */
export const SECONDS = { starting: 12, settings: 8, checking: 16, saving: 8, reopening: 6 };
export const BASE_SECONDS = Object.values(SECONDS).reduce((a, b) => a + b, 0);
const WINDOW_MS = 15_000, ENOUGH_MS = 1500, GUESS = 2e6;

export class Estimate {
	rate: number | null;
	slow: number;
	readonly #features: Record<string, Feature>;
	readonly #all: number;
	#seen: { t: number; bytes: number }[] = [];
	readonly #now: () => number;
	#work = { build: 0, own: 0 };

	constructor(r: Release, recipe: SetupRecord["recipe"], rate: number | null, slow: number, now: () => number = () => performance.now()) {
		this.rate = rate;
		this.slow = slow;
		this.#features = r.systems[recipe.system]!.features ?? {};
		this.#all = costOf(r, recipe).parts;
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

	begin(what: State | string): () => void {
		const t = this.#now(), build = this.#build(what);
		return () => {
			if (!build) return;
			this.#work.build += build;
			this.#work.own += (this.#now() - t) / 1000;
			if (this.#work.build >= 10) this.slow = Math.min(20, Math.max(0.3, this.#work.own / this.#work.build));
		};
	}

	#sum(r: SetupRecord, part: number, rate: number): { all: number; done: number; bytes: number } {
		let all = 0, done = 0, bytes = 0, now = false;
		const add = (s: number, is: "done" | "now" | "next") => {
			all += s;
			done += is === "done" ? s : is === "now" ? s * Math.min(1, part) : 0;
		};
		add(this.#all / rate, before("loading", r.state) ? "done" : r.state === "loading" ? "now" : "next");
		for (const s of Object.keys(SECONDS) as (keyof typeof SECONDS)[]) add(SECONDS[s] * this.slow, before(s, r.state) ? "done" : s === r.state ? "now" : "next");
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

	part(r: SetupRecord, part: number): number {
		const s = this.#sum(r, part, this.rate ?? GUESS);
		return s.done / s.all;
	}

	left(r: SetupRecord, part: number): number | null {
		if ((r.nextPackage ?? 0) < (r.recipe.packages?.length ?? 0) || (r.nextCommand ?? 0) < (r.recipe.commands?.length ?? 0)) return null;
		const s = this.#sum(r, part, this.rate ?? GUESS);
		return this.rate === null && s.bytes ? null : s.all - s.done;
	}
}

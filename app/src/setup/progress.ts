// SPDX-License-Identifier: 0BSD
// The page while setup works, and the page at its end. It shows what runner
// (run.ts) reports: the states, real bytes, and the time that is left.

import type { Release } from "../release.ts";
import { scene } from "../scene.ts";
import { size } from "../words.ts";
import { Messages, TroubleBox, type Trouble } from "./asking.ts";
import { h } from "./dom.ts";
import { drawFrame, pagesOf, plain, type Page } from "./frame.ts";
import { desktopPicture, terminalPicture } from "./pictures.ts";
import { checks, STATES, type SetupRecord, type State } from "./state.ts";
import { featureWords, list, text, time, upper } from "./words.ts";

type Shown = keyof typeof text.states;
interface Row {
	li: HTMLElement;
	more: HTMLElement;
	word: HTMLElement;
}
const SHOWN = STATES.filter((s): s is Shown => s in text.states);
export class Progress {
	readonly root: HTMLElement;
	readonly pages: Page[];
	readonly recipe: SetupRecord["recipe"];
	#onStop: () => void;
	/** Which kind of Linux it is, for the way to install a program. */
	#family: string;
	/** This Linux has settings that setup can change. */
	#sets: boolean;
	#bar = h("progress", { id: "setup-bar", max: 1000, "aria-labelledby": "setup-title" });
	#left = h("p", { className: "setup-left" }, text.progress.measuring);
	#rows = {} as Record<Shown, Row>;
	/** What a screen reader hears: each new step once, and not each number. */
	#said = h("p", { className: "for-reader", role: "status" });
	#trouble = new TroubleBox();
	#question: Trouble | null = null;
	#storage: Trouble | null = null;
	#says = new Messages();
	/** On the last page: what of the system files is still on its way. */
	#rest = h("p", { className: "quiet", id: "setup-rest" });

	constructor(root: HTMLElement, release: Release, { recipe, quick }: Pick<SetupRecord, "recipe" | "quick">, onStop: () => void) {
		this.root = root;
		this.recipe = recipe;
		this.pages = quick ? ["welcome", "progress"] : recipe.commands || recipe.packages ? ["welcome", "summary", "progress"] : pagesOf(release, recipe.system);
		this.#onStop = onStop;
		const { family } = release.systems[recipe.system]!;
		this.#family = family === "linux" ? recipe.system : family;
		this.#sets = "settings" in release.systems[recipe.system]!.agent.limits;
	}

	/** `before`: bytes that an earlier visit has loaded, when this one goes on with its work. */
	show(before: { done: number; all: number } | null = null): void {
		const t = text.progress, list = SHOWN.filter((s) => {
			if (s === "settings") return this.#sets;
			if (s === "checking") return checks(this.recipe);
			if (s === "features" || s === "packages" || s === "commands") return !!this.recipe[s]?.length;
			return true;
		});
		const rows = list.map((s) => {
			const more = h("span", { className: "step-more", style: "overflow-wrap:anywhere" }), word = h("span", { className: "for-reader" }, t.later), li = h("li", { "data-step": s, "data-s": "next" }, h("span", {}, text.states[s]), word, more);
			this.#rows[s] = { li, more, word };
			return li;
		});
		drawFrame(this.root, this.pages, "progress", {
			title: before ? t.again : t.title, lead: before ? (before.done < before.all ? t.againLeft(size(before.done), size(before.all - before.done)) : t.againLoaded) : t.lead,
			body: [
				h("div", { className: "setup-total" }, this.#bar, this.#left, this.#said), this.#trouble.box, h("ol", { className: "setup-steps" }, rows), this.#says.box,
			],
			side: [plain(t.stop, () => this.#onStop(), "setup-stop")],
		});
		this.root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	state(now: State): void {
		scene.tell({ step: now, life: "making" });
		const at = STATES.indexOf(now === "reopening" ? "saving" : now);
		for (const [s, { li, more, word }] of Object.entries(this.#rows) as [Shown, Row][]) {
			const i = STATES.indexOf(s), is = i < at ? "done" : i === at ? "now" : "next";
			li.dataset.s = is;
			if (is === "now") li.setAttribute("aria-current", "step");
			else li.removeAttribute("aria-current");
			word.textContent = is === "done" ? text.progress.done : is === "now" ? text.progress.now : text.progress.later;
			if (is !== "now") more.textContent = "";
			else if (this.#said.textContent !== text.states[s]) this.#said.textContent = text.states[s];
		}
	}

	#more(s: Shown, words: string): void {
		const r = this.#rows[s];
		if (r && r.more.textContent !== words) r.more.textContent = words;
	}
	bytes(done: number, all: number, rate: number | null): void {
		this.#more("loading", text.progress.loaded(size(done), size(all), rate ? size(rate) : ""));
	}
	/** The feature that is in work: number `n` of `all`. */
	feature(id: string, n: number, all: number): void {
		this.#more("features", text.progress.at(featureWords(id).title, n, all));
	}
	item(state: "packages" | "commands", value: string, n: number, all: number): void {
		this.#more(state, text.progress.at(value, n, all));
		this.#said.textContent = `${text.states[state]}, ${n} of ${all}`;
	}

	/** `part` from 0 to 1; `left` in seconds, null while nobody knows it. */
	total(part: number, left: number | null): void {
		scene.tell({ part: Math.round(part * 200) / 200 });
		this.#bar.value = Math.round(part * 1000);
		const unknown = this.recipe.commands?.length || this.recipe.packages?.length ? text.progress.fileTime : text.progress.measuring;
		// While setup waits, nobody knows when it ends.
		const words = this.#trouble.words ? text.progress.waiting : left === null ? unknown : text.progress.left(time(left));
		if (this.#left.textContent !== words) this.#left.textContent = words;
		document.title = `${Math.floor(part * 100)}% - bunix`;
	}

	/** Bytes of the system files that still come while Linux works already. */
	rest(left: number, noRoom: boolean): void {
		const words = !left ? text.ready.all : noRoom ? text.ready.noRoom(size(left)) : text.ready.rest(size(left));
		if (this.#rest.textContent !== words) this.#rest.textContent = words;
	}

	/** A line that Linux wrote. */
	line(l: string): void {
		this.#says.line(l);
	}

	/** Setup waits, and this is why. Null: it goes on. */
	trouble(x: Trouble | null): void {
		this.#question = x;
		this.#showTrouble();
	}

	full(retry: (() => void) | null): void {
		this.#storage = retry && { code: "disk-full", text: text.trouble.storeFull, buttons: [{ text: text.trouble.again, run: retry }] };
		this.#showTrouble();
	}

	#showTrouble(): void {
		const x = this.#storage ?? this.#question;
		if (!this.#trouble.show(x)) return;
		scene.tell({ trouble: x?.code ?? null });
		if (x) this.#left.textContent = text.progress.waiting;
	}

	/** The end. `name`: bunix-debian-13.8-desktop; `done`: features that are in; `missing`: features that the user goes on without; `failed`: those that are in, and failed their test. */
	ready(name: string, done: string[], missing: string[], failed: string[], open: () => void): void {
		const t = text.ready, { system, settings: { title, name: person } } = this.recipe, desktop = done.includes("desktop"), command = t.install[this.#family];
		document.title = "bunix";
		scene.tell({ step: null, part: 1, trouble: null, done });
		drawFrame(this.root, this.pages, "ready", {
			title: t.title, lead: t.lead(person.trim()),
			body: [
				...(missing.length ? [h("p", { className: "test" }, t.missing(list(missing.map((id) => featureWords(id).title))))] : []),
				...(failed.length ? [h("p", { className: "test" }, t.untested(upper(list(failed.map((id) => featureWords(id).title)))))] : []),
				h("div", { className: "ready-picture" }, desktop ? desktopPicture() : terminalPicture()), h("p", {}, title.trim(), h("span", { className: "full-name" }, name)),
				h("p", {}, desktop ? t.hintDesktop : t.hintText, !desktop && command ? ` ${t.installHint(command)}` : ""),
				this.#rest,
			],
			main: { text: t.main, run: open },
		});
		this.root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}
}

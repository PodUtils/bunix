// SPDX-License-Identifier: 0BSD
// The page while setup works, and the page at its end. It shows what runner
// (run.ts) reports: the states, real bytes, and the time that is left.

import type { Release } from "../release.ts";
import { scene } from "../scene.ts";
import { size } from "../words.ts";
import { h } from "./dom.ts";
import { drawFrame, pagesOf, plain, type Page } from "./frame.ts";
import { desktopPicture, terminalPicture } from "./pictures.ts";
import type { Recipe } from "./recipe.ts";
import { STATES, type SetupRecord, type State } from "./state.ts";
import { featureWords, list, text, time, upper } from "./words.ts";

type Shown = keyof typeof text.states;
interface Row {
	li: HTMLElement;
	more: HTMLElement;
	word: HTMLElement;
}
const SHOWN = STATES.filter((s): s is Shown => s in text.states);
/** Lines of Linux that the page keeps. */
const LINES = 400;

export interface Trouble {
	/** For the scene: "offline", "full" ... */
	code: string;
	text: string;
	buttons?: { text: string; run: () => void }[];
}

export class Progress {
	readonly root: HTMLElement;
	readonly pages: Page[];
	readonly recipe: Recipe;
	#onStop: () => void;
	#bar = h("progress", { id: "setup-bar", max: 1000, "aria-labelledby": "setup-title" });
	#left = h("p", { className: "setup-left" }, text.progress.measuring);
	#rows = {} as Record<Shown, Row>;
	/** What a screen reader hears: each new step once, and not each number. */
	#said = h("p", { className: "for-reader", role: "status" });
	#waits = "";
	#trouble = h("div", { className: "trouble", role: "alert", hidden: true });
	#out = h("pre", { tabindex: 0, "aria-label": text.progress.say });
	#lines: string[] = [];

	constructor(root: HTMLElement, release: Release, { recipe, quick }: Pick<SetupRecord, "recipe" | "quick">, onStop: () => void) {
		this.root = root;
		this.recipe = recipe;
		this.pages = quick ? ["welcome", "progress"] : pagesOf(release, recipe.system);
		this.#onStop = onStop;
	}

	/** `before`: bytes that an earlier visit has loaded, when this one goes on with its work. */
	show(before: { done: number; all: number } | null = null): void {
		const t = text.progress, list = SHOWN.filter((s) => s !== "features" || this.recipe.features.length);
		const rows = list.map((s) => {
			const more = h("span", { className: "step-more" }), word = h("span", { className: "for-reader" }, t.later), li = h("li", { "data-step": s, "data-s": "next" }, h("span", {}, text.states[s]), word, more);
			this.#rows[s] = { li, more, word };
			return li;
		});
		drawFrame(this.root, this.pages, "progress", {
			title: before ? t.again : t.title, lead: before ? (before.done < before.all ? t.againLeft(size(before.done), size(before.all - before.done)) : t.againLoaded) : t.lead,
			body: [
				h("div", { className: "setup-total" }, this.#bar, this.#left, this.#said), this.#trouble, h("ol", { className: "setup-steps" }, rows),
				h("details", { id: "setup-say", ontoggle: (e: Event) => (e.target as HTMLDetailsElement).open && (e.target as HTMLElement).scrollIntoView({ block: "end" }) }, h("summary", {}, t.say), this.#out),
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

	/** `part` from 0 to 1; `left` in seconds, null while nobody knows it. */
	total(part: number, left: number | null): void {
		scene.tell({ part: Math.round(part * 200) / 200 });
		this.#bar.value = Math.round(part * 1000);
		// While setup waits, nobody knows when it ends.
		const words = this.#waits ? text.progress.waiting : left === null ? text.progress.measuring : text.progress.left(time(left));
		if (this.#left.textContent !== words) this.#left.textContent = words;
		document.title = `${Math.floor(part * 100)}% - bunix`;
	}

	/** A line that Linux wrote. */
	line(s: string): void {
		this.#lines.push(s);
		if (this.#lines.length > LINES) this.#lines.splice(0, this.#lines.length - LINES);
		const end = this.#out.scrollTop + this.#out.clientHeight >= this.#out.scrollHeight - 8;
		this.#out.textContent = this.#lines.join("\n");
		if (end) this.#out.scrollTop = this.#out.scrollHeight;
	}

	/** Setup waits, and this is why. Null: it goes on. */
	trouble(x: Trouble | null): void {
		// The same words again: a button that has the focus must stay.
		if ((x?.text ?? "") === this.#waits) return;
		const had = this.#trouble.contains(document.activeElement);
		this.#waits = x?.text ?? "";
		scene.tell({ trouble: x?.code ?? null });
		if (x) this.#left.textContent = text.progress.waiting;
		this.#trouble.hidden = !x;
		this.#trouble.replaceChildren(...(x ? [h("p", {}, x.text), x.buttons?.length ? h("p", { className: "row" }, x.buttons.map((b, i) => h("button", { className: i ? "plain" : "main", onclick: b.run }, b.text))) : ""] : []));
		if (had && !x) this.root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	/** The end. `name`: bunix-debian-13.8-desktop; `done`: features that are in; `missing`: features that the user goes on without; `failed`: those that are in, and failed their test. */
	ready(name: string, done: string[], missing: string[], failed: string[], open: () => void): void {
		const t = text.ready, { system, settings: { title, name: person } } = this.recipe, desktop = done.includes("desktop"), command = t.install[system];
		document.title = "bunix";
		scene.tell({ step: null, part: 1, trouble: null, done });
		drawFrame(this.root, this.pages, "ready", {
			title: t.title, lead: t.lead(person.trim()),
			body: [
				...(missing.length ? [h("p", { className: "test" }, t.missing(list(missing.map((id) => featureWords(id).title))))] : []),
				...(failed.length ? [h("p", { className: "test" }, t.untested(upper(list(failed.map((id) => featureWords(id).title)))))] : []),
				h("div", { className: "ready-picture" }, desktop ? desktopPicture() : terminalPicture()), h("p", {}, title.trim(), h("span", { className: "full-name" }, name)),
				h("p", {}, desktop ? t.hintDesktop : t.hintText, !desktop && command ? ` ${t.installHint(command)}` : ""),
			],
			main: { text: t.main, run: open },
		});
		this.root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}
}

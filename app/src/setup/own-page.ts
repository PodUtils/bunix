// SPDX-License-Identifier: 0BSD
// The two pages of "Use your own Linux": what it takes, and what it does.

import { size } from "../words.ts";
import { Messages } from "./asking.ts";
import { h } from "./dom.ts";
import { drawFrame, plain } from "./frame.ts";
import { imageName, type OwnStep, type OwnView } from "./own.ts";
import { text } from "./words.ts";

const STEPS: OwnStep[] = ["helper", "tools", "read", "keep"];

export interface OwnChoice {
	/** The name that the user has typed. */
	name: string;
	/** Why the last try did not work. */
	no: string;
}

export function drawChoice(root: HTMLElement, x: OwnChoice, start: (source: File | string) => void, back: () => void): void {
	const t = text.own, why = h("p", { className: "trouble", id: "setup-no", role: "alert", tabindex: -1, hidden: !x.no }, x.no);
	const file = h("input", { type: "file", hidden: true, id: "own-file" }), name = h("input", { type: "text", id: "own-name", value: x.name, placeholder: "fedora:latest", autocomplete: "off", spellcheck: false, "aria-describedby": "own-name-help" });
	file.onchange = () => { if (file.files?.[0]) start(file.files[0]); };
	const get = () => {
		x.name = name.value.trim();
		const image = imageName(x.name);
		if (image) return start(image);
		why.textContent = t.badName;
		why.hidden = false;
		name.setAttribute("aria-invalid", "true");
		name.focus();
	};
	name.onkeydown = (e: KeyboardEvent) => {
		if (e.key !== "Enter" || e.repeat) return;
		e.preventDefault();
		get();
	};
	drawFrame(root, ["welcome", "progress"], "welcome", {
		title: t.title, lead: t.lead,
		body: [
			h("p", { className: "quiet" }, t.arm), h("p", { className: "quiet" }, t.time), why,
			h("h2", {}, t.fileTitle), h("p", {}, t.file), h("p", { className: "row" }, h("button", { className: "main", id: "own-choose", onclick: () => file.click() }, t.choose), file),
			h("h2", {}, t.imageTitle), h("div", { className: "field" }, h("label", { htmlFor: "own-name" }, t.image), name, h("p", { className: "quiet", id: "own-name-help" }, t.imageHelp)),
			h("p", { className: "row" }, h("button", { className: "plain", id: "own-get", onclick: get }, t.get)),
		],
		side: [plain(text.back, back, "setup-back")],
	});
	(x.no ? why : root.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
}

/** The work, step after step. */
export class OwnProgress implements OwnView {
	#rows = {} as Record<OwnStep, { li: HTMLElement; more: HTMLElement; word: HTMLElement }>;
	#said = h("p", { className: "for-reader", role: "status" });
	#says = new Messages();

	constructor(root: HTMLElement, onStop: () => void) {
		const t = text.own;
		drawFrame(root, ["welcome", "progress"], "progress", {
			title: t.working, lead: t.workingLead,
			body: [this.#said, h("ol", { className: "setup-steps" }, STEPS.map((s) => {
				const more = h("span", { className: "step-more" }), word = h("span", { className: "for-reader" }, text.progress.later), li = h("li", { "data-step": s, "data-s": "next" }, h("span", {}, t.steps[s]), word, more);
				this.#rows[s] = { li, more, word };
				return li;
			})), this.#says.box],
			side: [plain(t.stop, onStop, "setup-stop")],
		});
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	step(now: OwnStep): void {
		const at = STEPS.indexOf(now);
		for (const [i, s] of STEPS.entries()) {
			const { li, more, word } = this.#rows[s], is = i < at ? "done" : i === at ? "now" : "next";
			li.dataset.s = is;
			if (is !== "now") more.textContent = "";
			word.textContent = is === "done" ? text.progress.done : is === "now" ? text.progress.now : text.progress.later;
		}
		this.#said.textContent = text.own.steps[now];
	}
	bytes(n: number): void {
		this.#rows.read.more.textContent = text.own.bytes(size(n));
	}
	far(what: string, percent: number | null): void {
		const words = text.own.parts[what];
		if (words) this.#rows.read.more.textContent = percent === null ? words : `${words}: ${percent}%`;
	}
	line(s: string): void {
		this.#says.line(s);
	}
}

// SPDX-License-Identifier: 0BSD
// Small helpers for the page: views, the list of steps, one notice at a
// time, questions, and the problem page. No state of the machine is here.

import { faultGuide, guideUrl, noticeGuide } from "./help.ts";
import { secureProblem, type Problem } from "./checks.ts";
import type { Step } from "./session.ts";
import { size, words } from "./words.ts";

export type View = "wait" | "setup" | "steps" | "problem" | "other" | "off" | "machine" | "home";

export const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

let watch: (v: View) => void = () => {};
/** One listener for each change of the view. */
export const onView = (f: (v: View) => void): void => { watch = f; };

export function show(v: View): void {
	document.body.dataset.view = v;
	watch(v);
	const first = v === "problem" ? document.querySelector<HTMLElement>("#secure-address") : null;
	(first ?? document.querySelector<HTMLElement>(`#${v} button.main`))?.focus({ preventScroll: true });
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", props: Partial<HTMLElementTagNameMap[K]> = {}): HTMLElementTagNameMap[K] {
	const e = Object.assign(document.createElement(tag), props);
	if (text) e.textContent = text;
	return e;
}

// --- problems ------------------------------------------------------------------

function problemNode(p: Problem): HTMLElement {
	const box = make("div");
	box.dataset.problem = p.id;
	box.append(make("p", p.text));
	if (p.steps.length) {
		const ol = make("ol");
		for (const s of p.steps) {
			const item = make("li", s);
			if (p.id === "secure" && /^https?:$/.test(location.protocol)) {
				const target = new URL(location.href);
				target.protocol = "https:";
				target.username = target.password = "";
				item.replaceChildren(make("a", words.secureLink, { id: "secure-address", href: target.href, target: "_blank", rel: "noopener" }));
			}
			ol.append(item);
		}
		box.append(ol);
	}
	box.append(make("a", words.faultHelp(p.id), { href: guideUrl(faultGuide(p.id)), target: "_blank", rel: "noopener" }));
	return box;
}

export function showProblems(title: string, list: Problem[], log = ""): void {
	// An unavailable browser API can stop startup before the address check.
	if (window.isSecureContext === false && list[0]?.id === "unknown") {
		title = words.cannotStart;
		list = [secureProblem()];
	}
	el("problem-title").textContent = title;
	el("problem-list").replaceChildren(...list.map(problemNode));
	el("problem-log").textContent = log;
	el("problem-more").hidden = !log;
	show("problem");
}

// --- the steps of a start --------------------------------------------------------

/** Which steps a start has. The disk tells it: a golden machine has no cold boot. */
export type StartKind = "first" | "cold" | "unknown";
const LISTS: Record<StartKind, Exclude<Step, "ready">[]> = {
	unknown: ["kernel", "disk"],
	first: ["kernel", "disk", "memory", "name"],
	cold: ["kernel", "disk", "boot"],
};

export class Steps {
	#kind: StartKind = "unknown";
	#now: Step = "kernel";
	#since = performance.now();

	begin(title: string, kind: StartKind): void {
		el("steps-title").textContent = title;
		this.#kind = kind;
		this.#now = "kernel";
		this.#draw();
		this.more("");
		show("steps");
	}

	#draw(): void {
		const list = LISTS[this.#kind], at = this.#now === "ready" ? list.length : list.indexOf(this.#now);
		el("step-list").replaceChildren(...list.map((s, i) => {
			const li = make("li");
			li.dataset.step = s;
			li.dataset.s = i < at ? "done" : i === at ? "now" : "next";
			li.append(make("span", words.steps[s]), make("span"));
			return li;
		}));
	}

	at(s: Step): void {
		if (s === "memory" || s === "name") this.#kind = "first";
		if (s === "boot") this.#kind = "cold";
		this.#now = s;
		this.#since = performance.now();
		this.#draw();
	}

	/** Bytes of the step that runs now. */
	progress(done: number, all: number): void {
		const li = document.querySelector<HTMLElement>("#step-list li[data-s=now]");
		if (!li) return;
		(li.lastElementChild!.tagName === "PROGRESS" ? li.children[1]! : li.lastElementChild!).textContent = all ? `${size(done)} of ${size(all)}` : size(done);
		if (!all) return;
		let bar = li.querySelector("progress");
		if (!bar) li.append(bar = make("progress"));
		bar.max = all;
		bar.value = done;
	}

	/** Seconds in the step that runs now. */
	get seconds(): number {
		return (performance.now() - this.#since) / 1000;
	}

	/** The site sends nothing: say it, with a way to begin again. */
	silent(yes: boolean, retry: () => void): void {
		const warning = el("step-silent");
		if (warning.hidden === !yes) return;
		if (!yes && warning.contains(document.activeElement)) el("steps-title").focus({ preventScroll: true });
		warning.hidden = !yes;
		el("step-silent-text").textContent = words.silent;
		const guide = el<HTMLAnchorElement>("step-guide");
		guide.href = guideUrl(noticeGuide("silent"));
		guide.textContent = words.noticeHelp;
		el("step-again").textContent = words.tryAgain;
		el("step-again").onclick = retry;
	}

	more(text: string): void {
		el("step-more").textContent = text;
	}
}

// --- a notice over the status line -------------------------------------------------

export interface Action {
	text: string;
	run: () => unknown;
}

let current = "";

/** Show one notice. A new one takes the place of the old one. */
export function notice(id: string, text: string, actions: Action[] = [], closeText = "Close", topic = noticeGuide(id)): void {
	// The same notice again keeps its buttons: one of them can have the focus of the keyboard.
	const box = el("notice-buttons"), all = closeText ? [...actions, { text: closeText, run: () => {} }] : actions, same = current === id && all.length === box.children.length && all.every((a, i) => box.children[i]!.textContent === a.text);
	current = id;
	el("notice").hidden = false;
	el("notice").dataset.id = id;
	el("notice-text").textContent = text;
	const guide = el<HTMLAnchorElement>("notice-guide");
	guide.href = guideUrl(topic);
	guide.textContent = words.noticeHelp;
	el("notice").dataset.topic = topic;
	if (!same) box.replaceChildren(...all.map((a) => make("button", a.text)));
	for (const [i, a] of all.entries()) (box.children[i] as HTMLButtonElement).onclick = () => {
		dropNotice(id);
		void a.run();
	};
}

export function dropNotice(id?: string): void {
	if (id !== undefined && id !== current) return;
	current = "";
	el("notice").hidden = true;
}

/** A sentence over the terminal while the machine cannot take keys; "" removes it. */
export function cover(text: string): void {
	el("cover").hidden = !text;
	el("cover-text").textContent = text;
}

// --- questions -----------------------------------------------------------------------

export function dialog(id: string): HTMLDialogElement {
	const d = el<HTMLDialogElement>(id);
	for (const b of d.querySelectorAll<HTMLButtonElement>("button[value=close]")) b.onclick = () => d.close("");
	return d;
}

/** A question with one action. True: the user wants it. */
export function ask(title: string, text: string, yes: string, danger = false): Promise<boolean> {
	const d = dialog("d-ask");
	el("ask-title").textContent = title;
	const source = el("open-source");
	source.hidden = title !== words.openTitle || !source.textContent;
	el("ask-text").textContent = text;
	const b = el<HTMLButtonElement>("ask-yes");
	b.textContent = yes;
	b.className = danger ? "danger" : "main";
	return new Promise((resolve) => {
		b.onclick = () => d.close("yes");
		d.onclose = () => resolve(d.returnValue === "yes");
		d.returnValue = "";
		d.showModal();
	});
}

/** A file that the user picks, or null. */
export function pickFile(): Promise<File | null> {
	const i = el<HTMLInputElement>("file");
	i.value = "";
	return new Promise((resolve) => {
		i.onchange = () => resolve(i.files?.[0] ?? null);
		i.oncancel = () => resolve(null);
		i.click();
	});
}

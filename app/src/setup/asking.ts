// SPDX-License-Identifier: 0BSD
// What a page says while work waits, and what it asks when the work cannot go
// on by itself. Setup and "Add or remove programs" both use it.

import type { Fault } from "../../../mem/src/codes.ts";
import { h } from "./dom.ts";
import { PASSES, type Answer, type Asks } from "./patient.ts";
import { featureWords, text } from "./words.ts";

/** Lines of Linux that the page keeps. */
const LINES = 400;

export interface Trouble {
	/** For the scene: "content-offline", "disk-full" ... */
	code: string;
	text: string;
	buttons?: { text: string; run: () => void }[];
}

/** The box with the reason why work waits. */
export class TroubleBox {
	readonly box = h("div", { className: "trouble", role: "alert", hidden: true });
	/** The words that are there now. Empty: all goes on. */
	words = "";

	/** Null: it goes on. The result is false if nothing changed. */
	show(x: Trouble | null): boolean {
		// The same words again: a button that has the focus must stay.
		if ((x?.text ?? "") === this.words) return false;
		const had = this.box.contains(document.activeElement);
		this.words = x?.text ?? "";
		this.box.hidden = !x;
		this.box.replaceChildren(...(x ? [h("p", {}, x.text), x.buttons?.length ? h("p", { className: "row" }, x.buttons.map((b, i) => h("button", { className: i ? "plain" : "main", onclick: b.run }, b.text))) : ""] : []));
		if (had && !x) this.box.closest("main, section, div[id]")?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
		return true;
	}
}

/** The lines that Linux writes, one click away. */
export class Messages {
	#out = h("pre", { tabindex: 0, "aria-label": text.progress.say });
	#lines: string[] = [];
	readonly box = h("details", { id: "setup-say", ontoggle: (e: Event) => (e.target as HTMLDetailsElement).open && (e.target as HTMLElement).scrollIntoView({ block: "end" }) }, h("summary", {}, text.progress.say), this.#out);

	line(s: string): void {
		this.#lines.push(s);
		if (this.#lines.length > LINES) this.#lines.splice(0, this.#lines.length - LINES);
		const end = this.#out.scrollTop + this.#out.clientHeight >= this.#out.scrollHeight - 8;
		this.#out.textContent = this.#lines.join("\n");
		if (end) this.#out.scrollTop = this.#out.scrollHeight;
	}
}

const say = (f: Fault): string => ({
	"content-offline": navigator.onLine ? text.trouble.slow : text.trouble.offline, "content-missing": text.trouble.slow, "content-damaged": text.trouble.slow, "disk-full": text.trouble.full,
} as Partial<Record<Fault["code"], string>>)[f.code] ?? text.trouble.other;

/** The questions of patiently(), on a page. */
export function asking(show: (x: Trouble | null) => void, line: (s: string) => void, stop: AbortSignal): Pick<Asks, "waits" | "ask"> {
	return {
		waits: (f) => show(f && { code: f.code, text: say(f) }),
		ask: (f, id) => new Promise<Answer>((resolve, reject) => {
			const end = (a: Answer) => () => {
				show(null);
				resolve(a);
			}, t = text.trouble, full = f.code === "disk-full";
			stop.addEventListener("abort", () => reject(stop.reason as Error), { once: true });
			line(`${f.code}: ${f.detail}`);
			show({
				code: f.code, text: PASSES.includes(f.code) ? t.gaveUp : full || !id ? say(f) : id === "settings" ? t.settings(f.steps ?? []) : (f.tested ? t.tested : t.feature)(featureWords(id).title),
				buttons: [{ text: t.again, run: end("again") }, ...(id && !full ? [{ text: id === "settings" ? t.skipSettings : f.tested ? t.keep : t.skip(featureWords(id).title), run: end("skip") }] : [])],
			});
		}),
	};
}

/** Resolves after `ms`, or when the browser says that the line is back. */
export function pause(ms: number, stop: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const end = () => {
			clearTimeout(t);
			removeEventListener("online", end);
			stop.removeEventListener("abort", end);
			if (stop.aborted) reject(stop.reason as Error);
			else resolve();
		};
		const t = setTimeout(end, ms);
		addEventListener("online", end);
		stop.addEventListener("abort", end);
	});
}

// SPDX-License-Identifier: 0BSD
// What a page says while work waits, and what it asks when the work cannot go
// on by itself. Setup and "Add or remove programs" both use it.

import type { Room } from "../room.ts";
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
		if (had && !x) this.box.closest("section")?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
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
	"content-offline": navigator.onLine ? text.trouble.slow : text.trouble.offline, "content-missing": text.trouble.slow, "content-damaged": text.trouble.damaged, "disk-in-use": text.trouble.shared, "disk-full": text.trouble.full,
} as Partial<Record<Fault["code"], string>>)[f.code] ?? text.trouble.other;

/** The questions of patiently(), on a page. */
export function asking(show: (x: Trouble | null) => void, line: (s: string) => void, stop: AbortSignal, room?: () => Room | undefined): Pick<Asks, "waits" | "ask"> {
	// A question stays until the user answers it, also when the line comes and goes in the meantime.
	let open = false;
	return {
		waits: (f) => { if (!open) show(f && { code: f.code, text: say(f) }); },
		ask: (f, id, operation) => new Promise<Answer>((resolve, reject) => {
			stop.throwIfAborted();
			open = true;
			const abort = () => reject(stop.reason as Error);
			const end = (a: Answer) => () => {
				stop.removeEventListener("abort", abort);
				open = false;
				show(null);
				resolve(a);
			};
			const t = text.trouble, full = f.code === "disk-full", title = id ? featureWords(id).title : "";
			let reason = say(f);
			if (operation === "command") reason = "The command stopped before setup could mark it as done. It may already have changed files. Try again to run the command again.";
			else if (full && f.inLinux) {
				const short = room?.()?.take();
				reason = short === "full" ? t.noRoomHere : short === "reached" ? t.atLimit : t.guestFull;
			}
			else if (f.code === "content-damaged") reason = t.damaged;
			else if (PASSES.includes(f.code)) reason = t.gaveUp;
			else if (!full && operation === "update the desktop") reason = t.update;
			else if (!full && id) {
				if (operation === "remove") reason = f.needed?.length ? t.needed(title, f.needed) : t.notRemoved(title);
				else if (id === "settings") reason = t.settings(f.steps ?? []);
				else reason = (f.tested ? t.tested : t.feature)(title);
			}
			const buttons = [{ text: t.again, run: end("again") }];
			if (id && !full) buttons.push({ text: operation === "update the desktop" ? t.leave : operation === "remove" || f.tested ? t.keep : id === "settings" ? t.skipSettings : t.skip(title), run: end("skip") });
			stop.addEventListener("abort", abort, { once: true });
			line(`${f.code}: ${f.detail}`);
			show({ code: f.code, text: reason, buttons });
		}),
	};
}

/** Resolves after `ms`, or when the browser says that the line is back. */
export function pause(ms: number, stop: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		stop.throwIfAborted();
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

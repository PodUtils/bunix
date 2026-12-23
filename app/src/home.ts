// SPDX-License-Identifier: 0BSD
// The start page, as the boot menu of a PC with several systems. It is there
// only when this browser has more than one Linux, or when the user asks for
// it. The one that was used last stands first, and Enter opens it.

import { logo } from "../../design/src/samples.ts";
import { faultOf } from "../../mem/src/codes.ts";
import type { App } from "./main.ts";
import type { MachineRecord } from "./machines.ts";
import { scene } from "./scene.ts";
import { h } from "./setup/dom.ts";
import { plain } from "./setup/frame.ts";
import { text } from "./setup/words.ts";
import { ask, el, show } from "./ui.ts";
import type { OldMachine } from "./versions.ts";

/** A machine of this version of the page, or one that only an older version can start. */
type Entry = MachineRecord | OldMachine;
const isOld = (r: Entry): r is OldMachine => !("mac" in r);

/** What a machine is called: the name that the user gave it, or its full name. */
export const titleOf = (r: Entry): string => isOld(r) ? text.home.old : r.title || r.name || `${r.system} ${r.id.slice(0, 6)}`;

/** The time of the last use in words: "today at 14:05", "yesterday at 9:30", or a date. */
export function lastUsed(t: number, now = Date.now(), locale?: string): string {
	const day = (x: number) => { const d = new Date(x); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
	const days = Math.round((day(now) - day(t)) / 86_400_000), at = new Date(t).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
	return days === 0 ? text.home.today(at) : days === 1 ? text.home.yesterday(at) : text.home.date(new Date(t).toLocaleDateString(locale, { dateStyle: "medium" }));
}

export class Home {
	readonly app: App;
	constructor(app: App) {
		this.app = app;
	}

	/** Show the machines, and among them the setups that are not finished. */
	async open(): Promise<void> {
		const { machines, older } = this.app, [first, ...others] = [...await machines.list(), ...await machines.unfinished(), ...older].sort((a, b) => b.used - a.used), t = text.home;
		// The last one is gone: the first page of setup.
		if (!first) return location.assign(this.app.page);
		el("home").replaceChildren(
			h("h1", { id: "home-title", tabindex: -1 }, t.title),
			h("div", { className: "machine-first" }, ...this.#machine(first, "home-first"),
				h("p", { className: "row" }, this.#open(first, "main"), plain(t.add, () => location.assign("?new"), "home-new"), this.#delete(first))),
			others.length ? h("ul", { className: "machines" }, others.map((r) => h("li", {}, h("div", {}, ...this.#machine(r, `home-${r.id}`)), h("p", { className: "row" }, this.#open(r, "plain"), this.#delete(r))))) : "",
		);
		if (!isOld(first)) scene.tell({ system: first.system, name: first.name ?? null, title: first.title ?? null, features: first.features ?? [], life: "asleep" });
		show("home");
		el("home").querySelector<HTMLElement>("button.main")?.focus({ preventScroll: true });
	}

	#machine(r: Entry, id: string): (Node | false)[] {
		if (isOld(r)) return [h("h2", { id: `${id}-name` }, titleOf(r)), h("p", { className: "quiet" }, lastUsed(r.used))];
		const name = titleOf(r);
		return [h("h2", { id: `${id}-name` }, logo(r.system), name), name !== r.name && !!r.name && h("p", { className: "full-name" }, r.name), h("p", { className: "quiet" }, r.setup ? text.home.unfinished : lastUsed(r.used))];
	}

	#open(r: Entry, className: string): HTMLElement {
		// The page of that version opens it.
		if (isOld(r)) return h("button", { className, "aria-label": `${text.home.open}: ${titleOf(r)}`, onclick: () => location.assign(`?m=${r.id}`) }, text.home.open);
		const words = r.setup ? text.home.goOn : text.home.open;
		// The address names the machine, so a page that is loaded again opens the same one.
		return h("button", { className, "aria-label": `${words}: ${titleOf(r)}`, onclick: () => { history.replaceState(null, "", `?m=${r.id}`); void this.app.open(r).catch((e) => this.app.fail(faultOf(e))); } }, words);
	}

	/** One of an older version is deleted by its own page. */
	#delete(r: Entry): HTMLElement | null {
		if (isOld(r)) return null;
		const t = text.home;
		return h("button", { className: "plain", "aria-label": `${t.remove}: ${titleOf(r)}`, onclick: async () => {
			if (!(await ask(t.removeTitle(titleOf(r)), t.removeText, t.removeYes, true))) return;
			await this.app.removeOther(r).catch(async (e) => {
				this.app.note(`remove ${r.id}: ${faultOf(e).detail}`);
				await ask(t.cannotTitle, t.cannotText, t.ok);
			});
			await this.open();
		} }, t.remove);
	}
}

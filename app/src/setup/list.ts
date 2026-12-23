// SPDX-License-Identifier: 0BSD
// The start page, as the boot menu of a PC with several systems. It is there
// only when this browser has more than one Linux, or when the user asks for
// it. The one that was used last is the main button, so Enter opens it.

import { logo } from "../../../design/src/samples.ts";
import type { App } from "../main.ts";
import type { MachineRecord } from "../machines.ts";
import { scene } from "../scene.ts";
import { ask, el, show } from "../ui.ts";
import { faultOf } from "../../../mem/src/codes.ts";
import { h } from "./dom.ts";
import { plain } from "./frame.ts";
import { text } from "./words.ts";

/** What a machine is called: the name of the user for it, or its full name. */
export const titleOf = (r: MachineRecord): string => r.title || r.name || `${r.system} ${r.id.slice(0, 6)}`;

/** The time of the last use in words: "today at 14:05", "yesterday at 9:30", or a date. */
export function lastUsed(t: number, now = Date.now(), locale?: string): string {
	const day = (x: number) => { const d = new Date(x); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
	const days = Math.round((day(now) - day(t)) / 86_400_000), at = new Date(t).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
	return days === 0 ? text.machines.today(at) : days === 1 ? text.machines.yesterday(at) : text.machines.date(new Date(t).toLocaleDateString(locale, { dateStyle: "medium" }));
}

export class MachineList {
	readonly app: App;
	constructor(app: App) {
		this.app = app;
	}

	/** Show the machines, the last used one first. Unfinished setups are among them. */
	async open(): Promise<void> {
		const { machines } = this.app, all = [...await machines.list(), ...await machines.unfinished()].sort((a, b) => b.used - a.used), t = text.machines;
		if (!all.length) return location.assign(this.app.page.href);
		el("machines").replaceChildren(
			h("h1", { id: "machines-title", tabindex: -1 }, t.title),
			h("ul", { className: "machine-list" }, all.map((r, i) => this.#row(r, i === 0))),
			h("p", { className: "row" }, plain(t.add, () => location.assign("?new"), "machines-add")),
		);
		scene.tell({ system: all[0]!.system, name: all[0]!.name ?? null, title: all[0]!.title ?? null, features: all[0]!.features ?? [], life: "asleep" });
		show("machines");
		el("machines").querySelector<HTMLElement>("button.main")?.focus({ preventScroll: true });
	}

	#row(r: MachineRecord, first: boolean): HTMLElement {
		const t = text.machines, name = titleOf(r), id = `machine-${r.id}`;
		return h("li", { className: "machine-row", "data-system": r.system },
			logo(r.system),
			h("div", { className: "card-text" },
				h("span", { className: "card-title", id: `${id}-name` }, name),
				r.name && r.name !== name && h("span", { className: "full-name" }, r.name),
				h("span", { className: "card-line", id: `${id}-used` }, r.setup ? t.unfinished : lastUsed(r.used)),
			),
			h("button", { className: first ? "main" : "plain", id: `${id}-open`, "aria-describedby": `${id}-name ${id}-used`, onclick: () => void this.app.open(r) }, r.setup ? t.goOn : t.open),
			h("button", { className: "plain danger", "aria-describedby": `${id}-name`, onclick: () => void this.#remove(r) }, t.remove),
		);
	}

	async #remove(r: MachineRecord): Promise<void> {
		const t = text.machines, { app } = this;
		if (!(await ask(t.removeTitle(titleOf(r)), t.removeText, t.removeYes, true))) return;
		try {
			await app.removeOther(r);
		} catch (e) {
			app.note(`remove ${r.id}: ${faultOf(e).detail}`);
			await ask(t.cannotTitle, t.cannotText, t.ok);
		}
		await this.open();
	}
}

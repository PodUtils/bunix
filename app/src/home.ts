// SPDX-License-Identifier: 0BSD
// The start page, as the boot menu of a PC with several systems. It is there
// only when this browser has more than one Linux, or when the user asks for
// it. The one that was used last stands first, and Enter opens it.

import { logo } from "../../design/src/samples.ts";
import { CodedError, faultOf } from "../../mem/src/codes.ts";
import { alone } from "./claim.ts";
import type { App } from "./main.ts";
import { lockName, type MachineRecord } from "./machines.ts";
import { scene } from "./scene.ts";
import { h } from "./setup/dom.ts";
import { plain } from "./setup/frame.ts";
import { text } from "./setup/words.ts";
import { ask, el, show } from "./ui.ts";
import { say, words } from "./words.ts";

export const titleOf = (r: MachineRecord): string => r.title || r.name || `${r.system} ${r.id.slice(0, 6)}`;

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

	async open(): Promise<void> {
		const { machines } = this.app, records = new Map<string, MachineRecord>(), t = text.home;
		// A setup can finish between the two reads. Its ready record wins.
		for (const r of await machines.unfinished()) records.set(r.id, r);
		for (const r of await machines.list()) records.set(r.id, r);
		const [first, ...others] = [...records.values()].sort((a, b) => b.used - a.used);
		if (!first) return location.assign(this.app.page);
		el("home").replaceChildren(
			h("h1", { id: "home-title", tabindex: -1 }, t.title),
			h("div", { className: "machine-first" }, ...this.#machine(first, "home-first"),
				h("p", { className: "row" }, this.#open(first, "main"), plain(t.add, () => location.assign("?new"), "home-new"), this.#delete(first))),
			others.length ? h("ul", { className: "machines" }, others.map((r) => h("li", {}, h("div", {}, ...this.#machine(r, `home-${r.id}`)), h("p", { className: "row" }, this.#open(r, "plain"), this.#delete(r))))) : "",
		);
		scene.tell({ system: first.system, name: first.name ?? null, title: first.title ?? null, features: first.features ?? [], life: "asleep" });
		show("home");
	}

	#machine(r: MachineRecord, id: string): (Node | false)[] {
		const name = titleOf(r);
		return [h("h2", { id: `${id}-name` }, logo(r.system), name), name !== r.name && !!r.name && h("p", { className: "full-name" }, r.name), h("p", { className: "quiet" }, r.setup ? text.home.unfinished : lastUsed(r.used))];
	}

	#open(r: MachineRecord, className: string): HTMLElement {
		const words = r.setup ? text.home.goOn : text.home.open;
		return h("button", { className, "aria-label": `${words}: ${titleOf(r)}`, onclick: async () => {
			const home = el("home");
			if (home.inert) return;
			home.inert = true;
			try {
				history.replaceState(null, "", `?m=${r.id}`);
				await this.app.open(r);
			} catch (e) {
				this.app.fail(faultOf(e));
			} finally {
				home.inert = false;
			}
		} }, words);
	}

	async #remove(r: MachineRecord): Promise<void> {
		const name = lockName(r.id);
		// The list has no open disk to hand over. Hold both locks only while deleting.
		const did = await navigator.locks.request(name, { ifAvailable: true }, async (lock) =>
			!!lock && await alone(name, () => this.app.removeMachine(r.id, { setup: !!r.setup })));
		if (!did) throw new CodedError("disk-in-use", "another tab has the files open");
	}

	#delete(r: MachineRecord): HTMLElement {
		const t = text.home;
		return h("button", { className: "plain", "aria-label": `${t.remove}: ${titleOf(r)}`, onclick: async () => {
			const home = el("home");
			if (home.inert || !(await ask(t.removeTitle(titleOf(r)), r.setup ? text.progress.stopText : t.removeText, t.removeYes, true))) return;
			home.inert = true;
			try {
				await this.#remove(r);
			} catch (e) {
				const f = faultOf(e);
				this.app.note(`remove ${r.id}: ${f.detail}`);
				if (f.code === "disk-in-use") await ask(t.cannotTitle, t.cannotText, t.ok);
				else if (f.code === "state" && r.setup) await ask(text.progress.lateTitle, text.progress.lateText, t.ok);
				else await ask(words.didNotWork, say(f.code, navigator.onLine), t.ok);
			} finally {
				home.inert = false;
			}
			await this.open().catch((e) => this.app.fail(faultOf(e)));
		} }, t.remove);
	}
}

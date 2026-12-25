// SPDX-License-Identifier: 0BSD
// The start page for several Linux computers. The one used last stands first,
// and Enter opens it.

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

/** Number identical names in creation order, even when the last-used order changes. */
function labels(records: MachineRecord[]): Map<string, string> {
	const counts = new Map<string, number>(), names = new Map<string, string>();
	for (const r of records) {
		const name = titleOf(r);
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const used = new Set(counts.keys()), numbers = new Map<string, number>();
	for (const r of [...records].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))) {
		const base = titleOf(r);
		let name = base;
		if (counts.get(base)! > 1) {
			let n = numbers.get(base) ?? 0;
			do { name = `${base} (${++n})`; } while (used.has(name));
			numbers.set(base, n);
			used.add(name);
		}
		names.set(r.id, name);
	}
	return names;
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
		const all = [...records.values()].sort((a, b) => b.used - a.used), [first, ...others] = all, names = labels(all);
		if (!first) return location.assign(this.app.page);
		const actions = (r: MachineRecord, first: boolean) => h("p", { className: "row" },
			this.#open(r, names.get(r.id)!, first ? "main" : "plain"),
			first && plain(t.add, () => location.assign("?new"), "home-new"), this.#delete(r, names.get(r.id)!));
		el("home").replaceChildren(
			h("h1", { id: "home-title", tabindex: -1 }, t.title),
			h("div", { className: "machine-first" }, ...this.#machine(first, "home-first", names.get(first.id)!), actions(first, true)),
			others.length ? h("ul", { className: "machines" }, others.map((r) => h("li", {}, h("div", {}, ...this.#machine(r, `home-${r.id}`, names.get(r.id)!)), actions(r, false)))) : "",
		);
		scene.tell({ system: first.system, name: first.name ?? null, title: first.title ?? null, features: first.features ?? [], life: "asleep" });
		show("home");
	}

	#machine(r: MachineRecord, id: string, name: string): (Node | false)[] {
		return [h("h2", { id: `${id}-name`, style: "overflow-wrap:anywhere" }, logo(r.own ?? r.system), name), !!r.title && !!r.name && r.title !== r.name && h("p", { className: "full-name" }, r.name), h("p", { className: "quiet" }, r.setup ? text.home.unfinished : lastUsed(r.used))];
	}

	#open(r: MachineRecord, name: string, className: string): HTMLElement {
		const words = r.setup ? text.home.goOn : text.home.open;
		return h("button", { className, "aria-label": `${words}: ${name}`, onclick: async () => {
			const home = el("home");
			if (home.inert) return;
			home.inert = true;
			const at = Date.now();
			try {
				history.replaceState(null, "", `?m=${r.id}`);
				await this.app.open(r);
				const s = this.app.session;
				// Linux can take commands before its startup checks update the record.
				if (s?.record.id === r.id && s.state === "running" && s.record.used < at) {
					await s.set({ used: at }).catch((e) => this.app.note(`last used: ${faultOf(e).detail}`));
				}
			} catch (e) {
				this.app.fail(faultOf(e));
			} finally {
				home.inert = false;
			}
		} }, words);
	}

	async #remove(r: MachineRecord): Promise<void> {
		const name = lockName(r.id);
		const did = await navigator.locks.request(name, { ifAvailable: true }, async (lock) =>
			!!lock && await alone(name, () => this.app.removeMachine(r.id, { setup: !!r.setup })));
		if (!did) throw new CodedError("disk-in-use", "another tab has the files open");
	}

	#delete(r: MachineRecord, name: string): HTMLElement {
		const t = text.home;
		return h("button", { className: "plain", "aria-label": `${t.remove}: ${name}`, onclick: async () => {
			const home = el("home");
			if (home.inert || !(await ask(t.removeTitle(name), r.setup ? text.progress.stopText : t.removeText, t.removeYes, true))) return;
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

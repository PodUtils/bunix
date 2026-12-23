// SPDX-License-Identifier: 0BSD
// The two pages of "Add or remove programs": the choice, and the work. Linux
// goes on behind them, and all that runs in it stays.

import type { App } from "../main.ts";
import { size } from "../words.ts";
import { scene } from "../scene.ts";
import { canChange, planChange, runChange, type Change } from "./change.ts";
import { h } from "./dom.ts";
import { drawFrame, plain, type Page } from "./frame.ts";
import { asking, Messages, pause, TroubleBox } from "./asking.ts";
import { closure, without } from "./catalog.ts";
import { featureList } from "./pages.ts";
import { featureWords, list, text } from "./words.ts";
import { el, show } from "../ui.ts";

const PAGES: Page[] = ["features", "progress"];

export class Programs {
	readonly app: App;
	#stop: AbortController | null = null;

	constructor(app: App) {
		this.app = app;
	}

	get can(): boolean {
		const { session } = this.app;
		return !!session && session.state === "running" && canChange(session.system);
	}

	/** Show the choice, or return to work that is already under way. */
	open(): void {
		const { session } = this.app, t = text.programs, root = el("setup");
		if (!session || !this.can) return;
		if (this.#stop) {
			show("setup");
			root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
			return;
		}
		if (session.record.change) return void this.run(session.record.change);
		const all = session.system.features ?? {}, has = (session.record.features ?? []).filter((id) => Object.hasOwn(all, id));
		let wants = has;
		const note = h("p", { className: "quiet", role: "status" }), apply = () => {
			const c = planChange(all, has, wants);
			if (c.add.length || c.remove.length) void this.run(c);
			else this.#back();
		};
		const tell = () => {
			const c = planChange(all, has, wants), words = [
				...(c.add.length ? [t.adds(list(c.add.map((id) => featureWords(id).title)), size(c.add.reduce((n, id) => n + all[id]!.bytes, 0)))] : []),
				...(c.remove.length ? [t.removes(list(c.remove.map((id) => featureWords(id).title)))] : []),
			];
			note.textContent = words.join(" ") || t.nothing;
		};
		const body = featureList({ all, chosen: () => wants, pick: (id, on) => (wants = on ? closure(all, [...wants, id]) : without(all, wants, id)), bytes: (id) => all[id]!.bytes }, tell);
		scene.tell({ life: "awake", features: has });
		drawFrame(root, PAGES, "features", { title: t.title, lead: t.lead, body: [...body, note], main: { text: t.apply, run: apply }, side: [plain(t.back, () => this.#back(), "setup-back")] });
		show("setup");
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	/** Do a change, or go on with one that was cut. */
	async run(change: Change): Promise<void> {
		const { app } = this, { session } = app, t = text.programs, root = el("setup");
		if (!session || this.#stop) return;
		const stop = this.#stop = new AbortController(), says = new Messages(), trouble = new TroubleBox(), bar = h("progress", { id: "setup-bar", max: 1000, value: 0, "aria-labelledby": "setup-title" }), now = h("p", { className: "setup-left", role: "status" });
		drawFrame(root, PAGES, "progress", {
			title: t.working, lead: t.workingLead,
			body: [h("div", { className: "setup-total" }, bar, now), trouble.box, says.box], side: [plain(t.behind, () => this.#back(), "setup-back")],
		});
		show("setup");
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
		try {
			const { left, failed } = await runChange({
				system: session.system, record: () => session.record, machine: () => session.machine, set: (x) => session.set(x), stop: stop.signal, pause,
				view: {
					...asking((x) => trouble.show(x), (l) => says.line(l), stop.signal), log: (l) => app.note(l), line: (l) => says.line(l), part: (p) => (bar.value = Math.round(p * 1000)),
					step: (id, what, n, of) => (now.textContent = t.step[what](featureWords(id).title, n, of)),
				},
			}, change);
			stop.signal.throwIfAborted();
			app.look.machine(session.record);
			const names = (ids: string[]) => list(ids.map((id) => featureWords(id).title));
			drawFrame(root, PAGES, "ready", {
				title: t.done, lead: t.doneLead,
				body: [...(left.length ? [h("p", { className: "test" }, text.ready.missing(names(left)))] : []), ...(failed.length ? [h("p", { className: "test" }, text.ready.untested(names(failed)))] : [])],
				main: { text: t.back, run: () => this.#back() },
			});
			if (document.body.dataset.view === "setup") root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
		} catch (e) {
			if (!stop.signal.aborted) throw e;
		} finally {
			this.#stop = null;
		}
	}

	/** Back to Linux. Work that runs goes on behind it. */
	#back(): void {
		show("machine");
		this.app.screen?.focus();
	}

	/** Another tab gets the machine, or it ends: the rest of the work waits in the record. */
	end(): void {
		this.#stop?.abort(new Error("the machine is not in this tab any more"));
	}
}

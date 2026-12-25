// SPDX-License-Identifier: 0BSD
// Program changes continue when the user switches back to Linux.

import type { App } from "../main.ts";
import { size } from "../words.ts";
import { scene } from "../scene.ts";
import { canChange, planChange, runChange, type Change } from "./change.ts";
import { h } from "./dom.ts";
import { drawFrame, plain, type Page } from "./frame.ts";
import { asking, Messages, pause, TroubleBox } from "./asking.ts";
import { choose } from "./choices.ts";
import { chooser } from "./choose.ts";
import { featureWords, list, systemWords, text } from "./words.ts";
import { dropNotice, el, notice, show } from "../ui.ts";

const PAGES: Page[] = ["features", "progress"];

export class Programs {
	readonly app: App;
	#stop: AbortController | null = null;

	constructor(app: App) {
		this.app = app;
	}

	get can(): boolean {
		const { session } = this.app;
		return !!session && session.state === "running" && !session.without.length && canChange(session.system);
	}

	open(): void {
		const { session } = this.app, t = text.programs, root = el("setup");
		if (!session || !this.can) return;
		if (this.#stop) {
			dropNotice("programs-wait");
			show("setup");
			const at = root.querySelector<HTMLElement>(".trouble:not([hidden]) button") ?? root.querySelector<HTMLElement>("h1");
			at?.focus();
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
		const look = { everything: false, find: "" }, name = systemWords(session.record.system, session.system.title).title;
		const draw = () => drawFrame(root, PAGES, "features", {
			title: t.title, lead: t.lead,
			body: [...chooser({ all, chosen: () => wants, pick: (id, on) => (wants = choose(all, wants, id, on)), bytes: (id) => all[id]!.bytes, look, again: draw, why: text.features.notWith(name), system: name }, tell), note],
			main: { text: t.apply, run: apply }, side: [plain(t.back, () => this.#back(), "setup-back")],
		});
		scene.tell({ life: "awake", features: has });
		draw();
		show("setup");
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	async run(change: Change): Promise<void> {
		const { app } = this, { session } = app, t = text.programs, root = el("setup");
		if (!session || this.#stop || !change) return;
		dropNotice("programs");
		const stop = this.#stop = new AbortController(), says = new Messages(), trouble = new TroubleBox(), bar = h("progress", { id: "setup-bar", max: 1000, value: 0, "aria-labelledby": "setup-title" }), now = h("p", { className: "setup-left", role: "status" });
		// Opening a saved copy ends this session without handing it to another tab.
		session.addEventListener("state", () => {
			if (session.state === "gone") stop.abort(new Error("this Linux was closed"));
		}, { signal: stop.signal });
		const waiting = () => {
			if (document.body.dataset.view === "machine" && trouble.box.querySelector("button")) {
				notice("programs-wait", trouble.words, [{ text: "Show progress", run: () => this.open() }]);
			}
		};
		drawFrame(root, PAGES, "progress", {
			title: t.working, lead: t.workingLead,
			body: [h("div", { className: "setup-total" }, bar, now), trouble.box, says.box],
			side: [plain(t.behind, () => { this.#back(); waiting(); }, "setup-back")],
		});
		show("setup");
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
		try {
			const { left, failed, kept } = await runChange({
				system: session.system, record: () => session.record, machine: () => session.machine, set: (x) => session.set(x), stop: stop.signal, pause,
				view: {
					...asking((x) => {
						trouble.show(x);
						if (x?.buttons?.length) waiting();
						else dropNotice("programs-wait");
					}, (l) => says.line(l), stop.signal),
					log: (l) => app.note(l), line: (l) => says.line(l), part: (p) => (bar.value = Math.round(p * 1000)),
					step: (id, what, n, of) => (now.textContent = t.step[what](featureWords(id).title, n, of)),
				},
			}, change);
			stop.signal.throwIfAborted();
			app.record = session.record;
			app.look.machine(session.record);
			const names = (ids: string[]) => list(ids.map((id) => featureWords(id).title));
			const notes = [
				...(kept?.length ? [`Still installed: ${names(kept)}.`] : []),
				...(left.length ? [text.ready.missing(names(left))] : []),
				...(failed.length ? [text.ready.untested(names(failed))] : []),
			];
			drawFrame(root, PAGES, "ready", {
				title: t.done, lead: t.doneLead, body: notes.map((s) => h("p", { className: "test" }, s)),
				main: { text: t.back, run: () => this.#back() },
			});
			if (document.body.dataset.view === "setup") root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
			else if (document.body.dataset.view === "machine") notice("programs", [t.done, ...notes].join(" "));
		} catch (e) {
			if (!stop.signal.aborted) throw e;
		} finally {
			stop.abort();
			dropNotice("programs-wait");
			this.#stop = null;
		}
	}

	#back(): void {
		show("machine");
		this.app.screen?.focus();
	}

	end(): void {
		this.#stop?.abort(new Error("the machine is not in this tab any more"));
		dropNotice("programs-wait");
	}
}

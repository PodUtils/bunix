// SPDX-License-Identifier: 0BSD
// Program changes continue when the user switches back to Linux.

import type { App } from "../main.ts";
import type { Session } from "../session.ts";
import { size } from "../words.ts";
import { scene } from "../scene.ts";
import { costOf } from "./catalog.ts";
import { canChange, planChange, runChange, type Change } from "./change.ts";
import { h } from "./dom.ts";
import { drawFrame, plain, type Page } from "./frame.ts";
import { asking, Messages, pause, TroubleBox } from "./asking.ts";
import { choose, entry, singles } from "./choices.ts";
import { chooser } from "./choose.ts";
import { SetupOps } from "./guest.ts";
import { changes, look, type Here } from "./here.ts";
import { repairPackages } from "./repair-list.ts";
import { finish, unfinished } from "./left.ts";
import { featureWords, list, systemWords, text } from "./words.ts";
import { dropNotice, el, notice, show } from "../ui.ts";

const PAGES: Page[] = ["features", "progress"];

export class Programs {
	readonly app: App;
	#stop: AbortController | null = null;
	#legacy: Session | null = null;

	constructor(app: App) {
		this.app = app;
	}

	get can(): boolean {
		const { session } = this.app;
		return !!session && session.state === "running" && !session.without.length && canChange(session.system);
	}

	/** What this Linux has, as it says it itself. A record that says something else is put right. */
	async #look(session: Session): Promise<Here> {
		const { app } = this, m = session.machine, ops = m && new SetupOps(session.system.agent, () => m), was = session.record.features ?? [];
		app.newest ??= await app.content.release(app.site.release).catch(() => null);
		const here = await look(session.system, was, app.newest, async (names) => ops ? ops.present(names, 10_000).catch((e: Error) => (app.note(`programs: ${e.message}`), null)) : null);
		// What the release of this Linux does not know stays in its record as it is.
		const all = session.system.features ?? {}, has = [...was.filter((id) => !Object.hasOwn(all, id)), ...here.has];
		const same = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
		// While a change is not finished, the record is its plan: nothing is taken out of it.
		if (session.state !== "gone" && !session.record.change && !same(singles(here.all, was), singles(here.all, has))) {
			app.note(`programs: the record had ${was.join(", ") || "nothing"}, and Linux has ${has.join(", ") || "nothing"}`);
			await session.set({ features: has });
			if (app.session === session) app.record = session.record;
			app.look.machine(session.record);
		}
		return here;
	}

	/** After the start of Linux: go on with a change that was cut, and put a record of release three right. */
	async start(session: Session): Promise<void> {
		if (this.#stop || this.#legacy === session || this.app.session !== session) return;
		const { change, features = [] } = session.record, { features: all = {}, layered = [] } = session.system;
		if (change) {
			notice("programs", text.programs.cut, [{ text: text.programs.goOn, run: () => void this.run(change) }]);
			return;
		}
		const m = session.machine;
		const prior = [...new Set([...layered, ...session.record.recipe?.features ?? []])];
		const missing = prior.filter((id) => !features.includes(id));
		const stay = new Set([...repairPackages(session.system, features), ...session.record.recipe?.packages ?? []]);
		const allowed = repairPackages(session.system, missing).filter((p) => !stay.has(p) && !stay.has(p.split(":")[0]!));
		if (m && allowed.length && canChange(session.system)) {
			try {
				const names = await finish(m, "look", allowed);
				if (this.app.session !== session || session.record.change || this.#stop || this.#legacy === session) return;
				if (names.trim()) return this.#askLeft(session, names.trim().split("\n"));
			} catch (e) {
				this.#failure(session, e);
				return;
			}
		}
		if (this.can && features.some((id) => all[id] && !changes(all[id]) && !all[id].onBase && !layered.includes(id))) await this.#look(session);
	}

	#failure(session: Session, e: unknown): void {
		this.app.note(String(e));
		if (this.app.session === session && !this.#stop && !session.record.change) notice("programs", "Repair failed. " + (e as Error).message, [
			{ text: "Check again", run: () => this.start(session) },
		]);
	}

	#askLeft(session: Session, names: string[]): void {
		const t = text.programs, m = session.machine;
		if (!m || this.app.session !== session || session.record.change) return;
		notice("programs", t.leftovers(list(names)), [{ text: t.finish, run: async () => {
			if (this.app.session !== session || session.machine !== m || session.record.change || this.#stop || this.#legacy === session) return;
			this.#legacy = session;
			notice("programs", t.repairing);
			try {
				await finish(m, "remove", names);
				const half = await unfinished(m);
				if (half.some((p) => names.includes(p.name))) throw new Error("Linux still reports an unfinished package.");
				if (!await m.sync()) throw new Error("Linux could not save the repair.");
				if (this.app.session !== session) return;
				this.app.note("programs: repaired what a cut change left");
				if (half.length) notice("programs", t.unfinished(list(half.map((p) => p.name))));
				else dropNotice("programs");
			} catch (e) {
				this.#failure(session, e);
			} finally {
				if (this.#legacy === session) this.#legacy = null;
			}
		} }], t.notNow);
	}

	async open(): Promise<void> {
		const { session } = this.app, t = text.programs, root = el("setup");
		if (!session || !this.can || this.#legacy === session) return;
		if (this.#stop) {
			dropNotice("programs-wait");
			show("setup");
			const at = root.querySelector<HTMLElement>(".trouble:not([hidden]) button") ?? root.querySelector<HTMLElement>("h1");
			at?.focus();
			return;
		}
		if (session.record.change) return void this.run(session.record.change);
		const here = await this.#look(session), { all, has } = here;
		// Meanwhile the user can have asked a second time, or closed this Linux.
		if (this.#stop || this.#legacy === session || this.app.session !== session || !this.can) return;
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
		const seen = { everything: false, find: "" }, name = systemWords(session.record.system, session.system.title).title;
		const draw = () => drawFrame(root, PAGES, "features", {
			title: t.title, lead: t.lead,
			body: [
				...(here.never.length ? this.#never(session, here) : []),
				...chooser({
					all, chosen: () => wants, pick: (id, on) => (wants = choose(all, wants, id, on)), bytes: (id) => all[id]!.bytes, look: seen, again: draw, why: text.features.notWith(name), system: name,
					stays: here.stays, known: { ...all, ...session.system.features },
				}, tell), note,
			],
			main: { text: t.apply, run: apply }, side: [plain(t.back, () => this.#back(), "setup-back")],
		});
		scene.tell({ life: "awake", features: has });
		draw();
		show("setup");
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	/** Why some programs are not in the list, and the way to a Linux with them. */
	#never(session: Session, { never }: Here): Node[] {
		const { app } = this, t = text.programs, r = app.newest, system = r?.systems[session.record.system];
		const cost = r && system && costOf(r, { system: session.record.system, features: Object.keys(system.features ?? {}).filter((id) => system.features![id]!.recommended) });
		// Two names say enough. Single programs stand in their bundles.
		const names = list(never.filter((id) => id !== "desktop" && !entry(id)?.more && !never.some((b) => entry(b)?.of?.includes(id))).slice(0, 2).map((id) => featureWords(id).title));
		return [
			h("p", { className: "test", id: "programs-never" }, never.includes("desktop") ? t.noDesktop(names) : t.never(names), " ", t.another(cost ? size(cost.parts + cost.packages) : null)),
			h("p", {}, plain(text.home.add, () => void session.sleep().then(() => location.assign("?new")), "programs-new")),
		];
	}

	async run(change: Change): Promise<void> {
		const { app } = this, { session } = app, t = text.programs, root = el("setup");
		if (!session || this.#stop || this.#legacy === session || !change) return;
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
			const { all } = await this.#look(session);
			stop.signal.throwIfAborted();
			const { left, failed, kept, retained, unfinished } = await runChange({
				system: { ...session.system, features: { ...session.system.features, ...all } }, record: () => session.record, machine: () => session.machine, set: (x) => session.set(x), stop: stop.signal, pause,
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
				...(retained?.length ? [`Kept packages marked manual: ${list(retained)}.`] : []),
				...(kept?.length ? [`Still installed: ${names(kept)}.`] : []),
				...(left.length ? [text.ready.missing(names(left))] : []),
				...(failed.length ? [text.ready.untested(names(failed))] : []),
				...(unfinished?.length ? [t.unfinished(list(unfinished))] : []),
			];
			const title = unfinished?.length ? t.notDone : t.done;
			drawFrame(root, PAGES, "ready", {
				title, lead: unfinished?.length ? t.notDoneLead : t.doneLead, body: notes.map((s) => h("p", { className: "test" }, s)),
				main: { text: t.back, run: () => this.#back() },
			});
			if (document.body.dataset.view === "setup") root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
			else if (document.body.dataset.view === "machine") notice("programs", [title, ...notes].join(" "));
		} catch (e) {
			if (!stop.signal.aborted) {
				const why = (e as Error).message;
				app.note(`programs: ${why}`);
				drawFrame(root, PAGES, "ready", {
					title: t.notDone, lead: why,
					main: { text: t.goOn, run: () => this.open() }, side: [plain(t.back, () => this.#back(), "setup-back")],
					body: [],
				});
				if (document.body.dataset.view === "machine") notice("programs", t.notDone + ". " + why, [{ text: t.goOn, run: () => this.open() }]);
			}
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

// SPDX-License-Identifier: 0BSD
// The site has a newer Linux than the one that runs here. The user can have
// it: setup makes a new Linux beside the old one and takes the files of the
// user along (move.ts). The old one stays as it is until the user deletes it.

import { faultOf } from "../../../mem/src/codes.ts";
import type { App } from "../main.ts";
import type { MachineRecord } from "../machines.ts";
import type { Release, System } from "../release.ts";
import { getNote, setNote } from "../store.ts";
import { dropNotice, el, notice, show } from "../ui.ts";
import { size } from "../words.ts";
import { costOf } from "./catalog.ts";
import { bundled } from "./choices.ts";
import { h } from "./dom.ts";
import { drawFrame, plain } from "./frame.ts";
import { PLAIN, type Recipe } from "./recipe.ts";
import { featureWords, list, systemWords, text } from "./words.ts";

/** The note for the next page: which Linux it upgrades. */
const NOTE = "upgrade";

/** The same Linux with the newest system: the recipe, and what the new one does not have. */
export function newerRecipe(r: MachineRecord, newest: Release): { recipe: Recipe; gone: string[] } {
	const all = newest.systems[r.system]!.features ?? {}, has = r.features ?? [];
	return {
		recipe: {
			format: 1, system: r.system, features: bundled(all, has),
			settings: { ...PLAIN, ...r.recipe?.settings, title: r.title ?? "", memoryMiB: r.memoryMiB, diskGiB: r.diskGiB ?? null },
		},
		gone: has.filter((id) => !Object.hasOwn(all, id)),
	};
}

export class Upgrade {
	readonly app: App;
	/** For the tests: also to the very same system. */
	same = false;

	constructor(app: App) {
		this.app = app;
	}

	/** The newer release, if there is one for the Linux that runs here. */
	get to(): Release | null {
		const { session, newest } = this.app;
		if (!session || !newest || session.record.own || session.without.length) return null;
		const now = session.system, next = Object.hasOwn(newest.systems, session.record.system) ? newest.systems[session.record.system]! : null;
		return next && (this.same || next.image !== now.image) ? newest : null;
	}

	/** Say it one time for each new system. A "no" stays a "no"; the menu has the way at any time. */
	offer(): void {
		const { to, app } = this, { session } = app;
		if (!to || !session) return;
		const { record } = session, { image, title, version } = to.systems[record.system]!, t = text.upgrade;
		if (record.noUpgrade === image) return;
		const never = () => {
			dropNotice(NOTE);
			void session.set({ noUpgrade: image }).catch((e) => app.note(`upgrade: ${faultOf(e).detail}`));
		};
		notice(NOTE, t.offer(systemWords(record.system, title).title, version ?? ""), [{ text: t.look, run: () => (never(), this.open()) }, { text: t.no, run: never }], "");
	}

	open(): void {
		const { to, app } = this, { session } = app, t = text.upgrade, root = el("setup");
		if (!to || !session) return;
		const { record } = session, { recipe, gone } = newerRecipe(record, to), next = to.systems[record.system]!, c = costOf(to, recipe);
		const has = recipe.features.map((id) => featureWords(id).title), files = session.machine?.stats?.dataBytes ?? 0;
		const back = () => {
			show("machine");
			app.screen?.focus();
		};
		const full = (p: System) => [systemWords(record.system, p.title).title, p.version].filter(Boolean).join(" ");
		const row = (name: string, words: string) => h("div", {}, h("dt", {}, name), h("dd", {}, words));
		drawFrame(root, ["summary", "progress"], "summary", {
			title: t.title(systemWords(record.system, next.title).title), lead: t.lead,
			body: [
				h("dl", { className: "summary" }, row(t.now, full(session.system)), row(t.next, `${full(next)}${next.version === session.system.version ? t.build : ""}`), row(t.comes, `${t.files}${has.length ? ` ${t.programs(list(has))}` : ""} ${t.byHand}`), row(t.not, t.system), gone.length > 0 && row(t.gone, list(gone.map((id) => featureWords(id).title))), row(t.old, t.stays)),
				h("dl", { className: "summary numbers" }, row(text.summary.load, text.summary.about(size(c.parts + c.packages))), row(text.summary.space, text.summary.about(size(c.needs + files)))),
			],
			main: { text: t.main, run: () => void this.#go(record) }, side: [plain(text.programs.back, back, "setup-back")],
		});
		show("setup");
		root.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
	}

	/** Linux is saved, with all its files on its disk. The next page makes the new one. */
	async #go(r: MachineRecord): Promise<void> {
		const { app } = this, button = el<HTMLButtonElement>("setup-next");
		button.disabled = true;
		try {
			await app.session!.leave();
			setNote(NOTE, r.id);
			location.assign("?new");
		} catch (e) {
			app.note(`upgrade: ${faultOf(e).detail}`);
			show("machine");
			notice(NOTE, text.upgrade.busy);
		}
	}
}

/** The Linux that this page upgrades. The note counts one time. */
export async function takeUpgrade(app: App, release: Release): Promise<{ from: string; recipe: Recipe } | null> {
	const id = getNote(NOTE);
	setNote(NOTE, null);
	const r = typeof id === "string" ? (await app.machines.list()).find((x) => x.id === id) : null;
	return r && Object.hasOwn(release.systems, r.system) ? { from: r.id, recipe: newerRecipe(r, release).recipe } : null;
}

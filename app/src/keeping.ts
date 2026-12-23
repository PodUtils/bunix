// SPDX-License-Identifier: 0BSD
// Will the browser keep the files of Linux when the drive gets full? Chrome
// and Edge decide without a question, and can say yes at a later visit.

import { persistDisks } from "../../disk/src/place.ts";
import type { App } from "./main.ts";
import { getNote, setNote } from "./store.ts";
import { notice } from "./ui.ts";
import { words } from "./words.ts";

/** The page speaks of it at this visit, after this time. */
const VISITS = 3, AFTER_MS = 60_000;

/** The user hears of a "no" once, and not on the first day. */
export async function askToKeep(app: App): Promise<void> {
	const { session: s, menu } = app, kept = await persistDisks().catch(() => false), asked = getNote("asked");
	app.note(`the browser ${kept ? "keeps" : "does not promise to keep"} the files`);
	if (kept || asked.keep || !s || s.record.visits.resumed + s.record.visits.started < VISITS) return;
	await new Promise((r) => setTimeout(r, AFTER_MS));
	if (app.session !== s || s.state !== "running") return;
	setNote("asked", { ...asked, keep: true });
	notice("keep", words.notKept, [menu.install ? { text: words.install, run: () => menu.do("install") } : { text: words.saveFile, run: () => menu.do("save") }]);
}

/** The user installed the page. Only the browser can say if it now keeps the files. */
export async function installed({ menu }: App): Promise<void> {
	const kept = await persistDisks().catch(() => false);
	notice("keep", kept ? words.kept : words.notPromised, kept ? [] : [{ text: words.saveFile, run: () => menu.do("save") }]);
}

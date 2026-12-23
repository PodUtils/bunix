// SPDX-License-Identifier: 0BSD
// The browser can delete the files of a site when the drive is full. The page
// asks it to keep them, and tells the user once when it does not promise it.

import { persistDisks } from "../../disk/src/place.ts";
import type { App } from "./main.ts";
import { getNote, setNote } from "./store.ts";
import { notice } from "./ui.ts";
import { words } from "./words.ts";

/** The page speaks of the storage at this visit, after this time. */
const VISITS = 3, AFTER_MS = 60_000;

const ask = () => persistDisks().catch(() => false);
const saveFile = (app: App) => ({ text: words.saveFile, run: () => app.menu.do("save") });

/**
 * Ask the browser to keep the files. Chrome and Edge decide without a
 * question, and can say yes at a later visit. The user hears of a "no" once,
 * and not on the first day.
 */
export async function keepFiles(app: App): Promise<void> {
	const { session: s } = app, kept = await ask(), asked = getNote("asked");
	app.note(`the browser ${kept ? "keeps" : "does not promise to keep"} the files`);
	if (kept || asked.keep || !s || s.record.visits.resumed + s.record.visits.started < VISITS) return;
	await new Promise((r) => setTimeout(r, AFTER_MS));
	if (app.session !== s || s.state !== "running") return;
	setNote("asked", { ...asked, keep: true });
	notice("keep", words.notKept, [app.menu.install ? { text: words.install, run: () => app.menu.do("install") } : saveFile(app)]);
}

/** The user installed the page. Only the browser can say if it now keeps the files. */
export async function afterInstall(app: App): Promise<void> {
	const kept = await ask();
	notice("keep", kept ? words.kept : words.notPromised, kept ? [] : [saveFile(app)]);
}

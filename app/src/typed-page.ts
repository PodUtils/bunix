// SPDX-License-Identifier: 0BSD
// Joins typed.ts with the page: the line that shows the keys, and the shell.

import type { EarlyKeys } from "./keys-early.ts";
import type { App } from "./main.ts";
import { getNote, setNote } from "./store.ts";
import { asksForSecret, Typed } from "./typed.ts";
import { el } from "./ui.ts";

export function typedOf(app: App): Typed {
	addEventListener("pagehide", () => setNote("secret", app.screen && asksForSecret(app.screen.line) || null));
	return new Typed({
		early: (globalThis as { bunixKeys?: EarlyKeys }).bunixKeys ?? { list: [], onTake: null },
		keys: (d) => app.session?.write(d), pasted: (t) => app.screen?.pasted(t) ?? t, focus: () => (app.look.hurry(), app.screen?.focus()), secret: () => getNote("secret") === true,
		bracketed: () => app.screen?.term.modes.bracketedPasteMode ?? false,
		afterOutput: (done) => { if (app.screen) app.screen.term.write("", done); else done(); },
		show: (text) => {
			if (text) app.look.hurry();
			el("typed").hidden = !text;
			el("typed").textContent = text;
		},
	});
}

// SPDX-License-Identifier: 0BSD
// Edge can reopen the killed tab before the test asks for a new page.
// Observe the tab that owns the machine without closing it or taking over.
import type { Bench } from "../case.ts";
import type { Page } from "../chrome.ts";
import { sleep, Tab } from "../site.ts";

export async function returnedTab(x: Bench, init = ""): Promise<Tab> {
	const belongs = (p: Page) => (p as Page & { url(): string }).url().startsWith(x.s.url);
	const opened = x.b.ctx.pages().some(belongs) ? null : await x.tab(init);
	for (const end = Date.now() + 120000; Date.now() < end; await sleep(40)) {
		for (const p of x.b.ctx.pages().filter(belongs)) {
			const state = await p.evaluate<string, undefined>("document.body.dataset.view === 'problem' ? 'problem' : globalThis.bunix?.session?.state").catch(() => "");
			if (state === "problem") throw new Error(`the restored page shows a problem: ${await p.textContent("#problem")}`);
			if (state !== "running") continue;
			const t = new Tab(p, x.s);
			if (p !== opened?.p) {
				if (init) await p.addInitScript(init);
				x.note("observed the machine in the tab restored by the browser");
			}
			return t;
		}
	}
	throw new Error("no restored tab has a running machine");
}

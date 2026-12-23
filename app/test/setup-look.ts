// SPDX-License-Identifier: 0BSD
// What a test of setup sees on the page.

import { sleep, type Tab } from "./site.ts";

export const page = (t: Tab) => t.p.evaluate("document.getElementById('setup').dataset.page ?? ''") as Promise<string>;
export const step = (t: Tab) => t.p.evaluate("document.body.dataset.sceneStep ?? ''") as Promise<string>;
export const text = (t: Tab) => t.p.evaluate("document.getElementById('setup').innerText") as Promise<string>;
export const log = (t: Tab) => t.p.evaluate("bunix.log.join('\\n')") as Promise<string>;

/** Wait for something on the page. It ends at once when setup needs the user, or the page shows a problem. */
export async function until(t: Tab, what: string, js: string, ms: number): Promise<void> {
	for (const end = Date.now() + ms; ;) {
		const [ok, bad] = await t.p.evaluate(`[!!(${js}), document.body.dataset.view === "problem" || !!document.querySelector(".trouble:not([hidden]) button")]`) as [boolean, boolean];
		if (ok) return;
		if (bad || Date.now() > end) throw new Error(`${bad ? "a problem" : `${ms} ms`} before: ${what}\n${await t.p.evaluate("document.querySelector('.trouble')?.innerText + '\\n--- Linux says\\n' + (document.querySelector('#setup-say pre')?.textContent ?? '').slice(-3000)")}\n---\n${await log(t)}`);
		await sleep(100);
	}
}

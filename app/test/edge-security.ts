// SPDX-License-Identifier: 0BSD
// The real Edge with its real setting "Enhance your security on the web", in
// a profile of its own, and a site that this Edge has never seen. (Edge
// treats localhost in another way, so a test there shows nothing.)
//   CHROME=msedge.exe node test/edge-security.ts

import { Chrome, profile, sleep, Tab, TestSite } from "./site.ts";
import type { Page } from "./chrome.ts";

const s = await new TestSite().start(), host = `never-seen-${Date.now()}.example`, origin = `http://${host}:${s.port}`;
Object.defineProperty(s, "url", { value: `${origin}/` });
const b = await Chrome.launch(profile("edge-security"), { args: [`--host-resolver-rules=MAP ${host} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=${origin}`] });
const ALL = `const all = (r = document, o = []) => { for (const e of r.querySelectorAll("*")) { o.push(e); if (e.shadowRoot) all(e.shadowRoot, o); } return o; };`;

/** Click the switch of the setting, as a user does. The result is its new state. */
async function flip(p: Page): Promise<unknown> {
	const find = `${ALL} const s = all().find((e) => e.tagName === "FLUENT-SWITCH" && /Enhance your security/.test(e.getAttribute("aria-label") || ""));`;
	await p.waitForFunction(`(() => { ${find} return !!s; })()`, null, { timeout: 30_000 });
	await p.evaluate(`(() => { ${find} s.click(); })()`);
	await sleep(2500);
	return p.evaluate(`(() => { ${find} return s.checked; })()`);
}

let bad = 0;
const check = (ok: unknown, what: string, more: unknown = "") => {
	if (!ok) bad++;
	console.log(`${ok ? "pass" : "FAIL"} ${what}${ok ? "" : `: ${String(more).slice(0, 600)}`}`);
};
try {
	console.log(`browser ${b.ctx.browser()?.version() ?? ""}`);
	const settings = await b.ctx.newPage();
	await settings.goto("edge://settings/privacy/security");
	check(await flip(settings) === true, "the setting is on (its recommended level)");
	const t = await Tab.open(b, s);
	await t.waitView("problem", 60_000).catch(() => {});
	const text = await t.p.textContent("#problem"), jspi = await t.p.evaluate("typeof WebAssembly.Suspending");
	check(jspi === "undefined", "Edge took the feature away from the new site", jspi);
	check(await t.view() === "problem" && /Edge has its enhanced security on for this site/.test(text ?? ""), "the page names the setting", text);
	await settings.bringToFront();
	check(await flip(settings) === false, "the setting is off again");
	await t.p.bringToFront();
	await t.p.click("#again");
	await t.p.waitForFunction("document.body?.dataset.view === 'front'", null, { timeout: 60_000 }).catch(() => {});
	check(await t.view() === "setup", "\"Try again\" goes on", await t.p.textContent("#problem"));
} finally {
	await b.close();
	await s.stop();
}
process.exit(bad ? 1 : 0);

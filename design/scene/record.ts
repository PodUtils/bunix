// SPDX-License-Identifier: 0BSD
// The terminal of a real system, for the scene: starts the site in OUT, whose
// only system is SYSTEM, and photographs its shell in the page itself.
//
//   node design/scene/record.ts SYSTEM DIR      OUT: the site, CHROME: the browser, TEST_WORK: a directory on a disk
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";
import { ANY_PROMPT, recordTerminal } from "./terminal.ts";

const [system, dir] = process.argv.slice(2);
if (!system || !dir) throw new Error("usage: record.ts SYSTEM DIR");
const site = await new TestSite({ brotli: true }).start(), home = profile(`record-${process.pid}`), browser = await Chrome.launch(home);
try {
	const t = await Tab.open(browser, site, "globalThis.bunixTest = { session: { background: false } }");
	await t.waitView("setup", 120_000);
	// The way of a user, so that the Linux has the name that setup gives it.
	await t.p.click("#setup button.main");
	await t.waitFor("document.querySelector('#setup').dataset.page === 'ready'", 400_000);
	await t.p.click("#setup button.main");
	await t.waitRunning(300_000);
	await t.waitText(ANY_PROMPT, 240_000);
	await recordTerminal(t, dir, system);
	console.log(await t.text());
} finally {
	await browser.close();
	await site.stop();
	rmSync(home, { recursive: true, force: true });
}
process.exit(0);

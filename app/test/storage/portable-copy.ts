// SPDX-License-Identifier: 0BSD
// Restore in a clean browser after the source image becomes unavailable.

import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";
import { allow, drop } from "./user-dir.ts";

const site = await new TestSite().start(), dir = profile("portable-copy");
const drive = join(dir, "Work"), first = join(dir, "source"), second = join(dir, "destination");
let browser: Chrome | undefined;
try {
	mkdirSync(drive, { recursive: true });
	for (const p of [first, second]) allow(p, site.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
	browser = await Chrome.launch(first);
	const source = await Tab.open(browser, site);
	await source.waitView("front");
	await source.p.click("#start");
	await source.waitRunning();
	await source.waitText(PROMPT);
	await source.must("printf portable-copy-proof > /home/user/proof && sync");
	await source.p.evaluate("bunix.session.machine.fetchRest()");
	await drop(browser, source.p, drive);
	await source.p.evaluate("bunix.storage.setCopy(dropped)");
	await source.p.waitForFunction("bunix.storage.choice.copy?.saved > 0", undefined, { timeout: 180_000 });
	const image = site.main.image;
	await browser.close();
	browser = undefined;

	// The new profile can get the application and kernel. Only the image is unavailable.
	site.refuse = (path) => path.startsWith(`/c/${image}/`);
	browser = await Chrome.launch(second);
	const destination = await Tab.open(browser, site);
	await destination.waitView("front");
	await drop(browser, destination.p, drive);
	await destination.p.evaluate("window.showDirectoryPicker = async () => dropped");
	await destination.p.click("#open-folder");
	await destination.p.waitForFunction("document.getElementById('d-copy').open", undefined, { timeout: 20_000 });
	await destination.p.click("#copy-ok");
	await destination.waitRunning();
	assert.equal(await destination.must("cat /home/user/proof"), "portable-copy-proof");
	console.log("A fresh profile restored the saved file with the source image unavailable on the site.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

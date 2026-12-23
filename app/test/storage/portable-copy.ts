// SPDX-License-Identifier: 0BSD
// Restore in a clean browser after the source image becomes unavailable.
// RESTORE_SITE can name another built site whose release omits the source image.

import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";
import { allow, drop } from "./user-dir.ts";

const site = await new TestSite().start(), root = profile("portable-copy");
const drive = join(root, "Work"), again = join(root, "Second"), first = join(root, "source"), second = join(root, "destination");
let browser: Chrome | undefined, target = site;
try {
	if (process.env.RESTORE_SITE) {
		const old = process.env.OUT;
		process.env.OUT = process.env.RESTORE_SITE;
		try {
			target = await new TestSite().start();
		} finally {
			if (old === undefined) delete process.env.OUT;
			else process.env.OUT = old;
		}
		assert.ok(!target.release.parts[site.main.image], "the destination catalog must omit the source image");
	}
	mkdirSync(drive, { recursive: true });
	mkdirSync(again);
	allow(first, site.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
	allow(second, target.url.replace(/\/$/, ""), [{ path: drive, directory: true }, { path: again, directory: true }]);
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

	target.refuse = (path) => path.startsWith(`/c/${image}/`);
	browser = await Chrome.launch(second);
	const destination = await Tab.open(browser, target);
	await destination.waitView("front");
	await drop(browser, destination.p, drive);
	await destination.p.evaluate("window.showDirectoryPicker = async () => dropped");
	await destination.p.click("#open-folder");
	await destination.p.waitForFunction("document.getElementById('d-copy').open", undefined, { timeout: 20_000 });
	await destination.p.click("#copy-ok");
	await destination.waitRunning();
	assert.equal(await destination.p.evaluate("bunix.session.system.image"), image);
	assert.equal(await destination.must("cat /home/user/proof"), "portable-copy-proof");
	console.log("A clean profile restored the guest file with remote image requests refused.");

	if (target !== site) {
		await drop(browser, destination.p, again);
		await destination.p.click("#m-more");
		await destination.p.click("[data-do=folders]");
		await destination.p.click("#fo-copy");
		await destination.p.waitForFunction("bunix.storage.choice.copy?.saved > 0 || document.getElementById('fo-say').textContent", undefined, { timeout: 180_000 });
		const said = await destination.p.textContent("#fo-say");
		assert.ok(await destination.p.evaluate("bunix.storage.choice.copy?.saved > 0"), said ?? "the restored machine could not make a new copy");
		console.log("The destination also backed up the restored machine through its folder dialog.");
	}
} finally {
	await browser?.close();
	if (target !== site) await target.stop();
	await site.stop();
	rmSync(root, { recursive: true, force: true });
}

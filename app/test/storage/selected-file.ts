// SPDX-License-Identifier: 0BSD
// Replace a selected file with another complete machine between inspection and consent.

import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";
import { allow, drop } from "./user-dir.ts";

const site = await new TestSite().start(), root = profile("selected-version"), drive = join(root, "Work"), profileDir = join(root, "profile");
let browser: Chrome | undefined;
try {
	mkdirSync(drive, { recursive: true });
	allow(profileDir, site.url.replace(/\/$/, ""), [{ path: drive, directory: true }]);
	browser = await Chrome.launch(profileDir);
	const tab = await Tab.open(browser, site);
	await tab.waitView("front");
	await tab.p.click("#start");
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	await drop(browser, tab.p, drive);
	const save = (name: string) => tab.p.evaluate(`(async () => {
		const to = await dropped.getFileHandle(${JSON.stringify(name)}, { create: true });
		const s = bunix.session;
		await s.saveTo({to, about: bunix.storage.about(s.record, s.release), whole: false});
	})()`);
	await tab.must("printf first > /home/user/version && sync");
	await save("selected.bunix");
	await tab.must("printf second > /home/user/version && head -c 200000 /dev/urandom > /home/user/extra && sync");
	await save("other.bunix");
	const before = await tab.p.evaluate<string[], undefined>("bunix.machines.list().then(all => all.filter(r => r.state === 'ready').map(r => r.id).sort())");
	await tab.p.evaluate(`(async () => {
		bunix.offered.place = true;
		const file = await dropped.getFileHandle("selected.bunix");
		window.showOpenFilePicker = async () => [file];
	})()`);
	await tab.p.click("#m-more");
	await tab.p.click("[data-do=open]");
	await tab.p.waitForFunction("document.getElementById('d-open').open");
	renameSync(join(drive, "selected.bunix"), join(drive, "original.bunix"));
	renameSync(join(drive, "other.bunix"), join(drive, "selected.bunix"));
	await tab.p.click("#open-place");
	await tab.p.click("#open-ok");
	await tab.p.waitForFunction(`(() => {
		const n = document.getElementById("notice");
		return !n.hidden && n.dataset.id === "open" &&
			document.getElementById("notice-text").textContent.includes("Nothing was changed");
	})()`, undefined, { timeout: 30_000 });
	const after = await tab.p.evaluate<string[], undefined>("bunix.machines.list().then(all => all.filter(r => r.state === 'ready').map(r => r.id).sort())");
	assert.deepEqual(after, before);
	assert.equal(await tab.must("cat /home/user/version"), "second");
	console.log("The selected file changed after inspection. No imported machine became ready and the running guest kept its work.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(root, { recursive: true, force: true });
}

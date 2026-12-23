// SPDX-License-Identifier: 0BSD
// The status line and the storage dialog both describe this machine's drive use.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";
import { size } from "../../src/words.ts";

const site = await new TestSite().start(), dir = profile("drive-total");
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site);
	await tab.waitView("front");
	await tab.p.click("#start");
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	await tab.must("printf saved >/home/user/status-test && sync");
	await tab.p.evaluate("bunix.session.keep()");
	const start = Date.now();
	let matched = false;
	for (let i = 0; i < 12; i++) {
		const sample = await tab.p.evaluate<{ shown: string; ram: number; data: number; image: number }, undefined>(`(async () => {
			const u = await bunix.storage.use();
			return {shown: document.getElementById("s-disk").textContent, ram: u.drive.memory, data: u.drive.changes, image: u.drive.image};
		})()`);
		if (sample.ram > 1048576 && sample.shown === "Drive: " + size(sample.ram + sample.data + sample.image)) { matched = true; break; }
		await new Promise((done) => setTimeout(done, 500));
	}
	assert.ok(matched, "the status did not acquire the saved-memory bytes before the dialog opened");
	console.log("Status matched independently of the dialog after", Date.now() - start, "ms");
	await tab.p.click("#m-more");
	await tab.p.click("[data-do=memory]");
	await tab.p.waitForFunction("document.getElementById('d-storage').open");
	const counts = await tab.p.evaluate<{ changes: number; image: number; memory: number }, undefined>("bunix.storage.use().then(x => x.drive)");
	assert.ok(counts.memory > 1 << 20, "the test needs a saved machine");
	const expected = size(counts.changes + counts.image + counts.memory);
	const dialog = await tab.p.textContent("#st-sum"), status = await tab.p.textContent("#s-disk");
	console.log(JSON.stringify({ counts, expected, dialog, status }));
	assert.ok(dialog?.includes(expected));
	assert.equal(status, `Drive: ${expected}`);
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

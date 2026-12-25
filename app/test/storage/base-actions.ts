// SPDX-License-Identifier: 0BSD
// Exercise recovery buttons on the built page. The worker tests check the reads.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "../site.ts";

const site = await new TestSite().start(), dir = profile("base-actions");
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site);
	await tab.waitView("setup");
	await tab.p.evaluate(`(async () => {
		const storage = bunix.storage;
		const file = await (await navigator.storage.getDirectory()).getFileHandle("moved.bunix", { create: true });
		storage.session = { record: { id: "test", system: "debian", storage: { base: { name: "original.bunix", whole: true } } },
			release: { systems: { debian: { abilities: [] } } }, system: { abilities: [] }, state: "running" };
		window.picks = [];
		window.showOpenFilePicker = async () => [file];
		storage.setBase = async (record, handle) => {
			picks.push([record.id, await handle.isSameEntry(file)]);
		};
		window.baseNote = (state) => {
			const detail = { t: "storage", what: "base", state };
			storage.notes.set("base", detail);
			storage.dispatchEvent(new CustomEvent("note", { detail }));
		};
	})()`);
	for (const state of ["lost", "changed", "damaged", "degraded"]) {
		await tab.p.evaluate(`baseNote("${state}")`);
		const labels = await tab.p.evaluate<string[], undefined>('Array.from(document.querySelectorAll("#notice-buttons button"), b => b.textContent)');
		assert.ok(labels.includes("Pick the file"), `${state} has no file picker`);
		assert.equal(await tab.p.evaluate('document.getElementById("cover").hidden'), state === "degraded");
		await tab.p.click('#notice-buttons button:text-is("Pick the file")');
		await tab.p.waitForFunction(`picks.length === ${["lost", "changed", "damaged", "degraded"].indexOf(state) + 1}`);
	}
	assert.deepEqual(await tab.p.evaluate("picks"), Array.from({ length: 4 }, () => ["test", true]));
	await tab.p.evaluate('baseNote("ok")');
	assert.equal(await tab.p.evaluate('document.getElementById("notice").hidden'), true);
	assert.equal(await tab.p.evaluate('document.getElementById("cover").hidden'), true);
	console.log("Four recovery states offered the verified-file action. Recovery cleared the notice.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

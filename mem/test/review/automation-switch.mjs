// SPDX-License-Identifier: 0BSD
// Change the session automation setting on one test machine across visits.
// Run against a built product with OUT, TEST_WORK, NODE_PATH_DIR and CHROME.
import assert from "node:assert/strict";
import { BUCKET } from "../../../app/src/content.ts";
import { ramPath } from "../../../app/src/machines.ts";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../../../app/test/site.ts";
import { FILES } from "../../src/snapfile.ts";
import { drop } from "../leftovers.ts";

const site = await new TestSite().start(), dir = profile("automation-switch");
let browser;

async function open(auto) {
	browser = await Chrome.launch(dir);
	return Tab.open(browser, site, `globalThis.bunixTest = { session: { auto: ${auto} } };`);
}

async function close(tab) {
	// Leave no product tab for the browser to open before the next test setting is applied.
	await tab.p.goto("about:blank");
	await browser.close();
	browser = undefined;
}

async function signatures(tab, path) {
	return tab.p.evaluate(async ({ bucket, path, names }) => {
		const storage = navigator.storageBuckets ? await navigator.storageBuckets.open(bucket) : navigator.storage;
		let dir = await storage.getDirectory();
		for (const part of path.split("/")) dir = await dir.getDirectoryHandle(part);
		const entries = [];
		for (const name of names) {
			const f = await (await dir.getFileHandle(name)).getFile();
			const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()));
			entries.push({ name, bytes: f.size, hash: Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") });
		}
		return entries;
	}, { bucket: BUCKET, path, names: FILES });
}

try {
	let tab = await open(true);
	await tab.waitView("setup");
	await tab.p.evaluate("void bunix.first()");
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	await tab.type('X=original; echo first >before-choice; sync; echo prepared-"$X"');
	await tab.waitText(/\nprepared-original\n/);
	await tab.waitFor('bunix.session.machine.state === "parked" && bunix.session.machine.stats?.saved', 120_000);
	const id = await tab.p.evaluate("bunix.record.id"), path = ramPath(id);
	await tab.p.evaluate("bunix.session.sleep()");
	const before = await signatures(tab, path);
	assert.ok(before.some(f => f.bytes > 0));
	await close(tab);

	tab = await open(false);
	assert.equal((await tab.waitRunning()).how, "resumed");
	assert.equal(await tab.p.evaluate("bunix.record.id"), id);
	await tab.type('echo prior-"$X"; echo second >while-off; sync; echo off-complete');
	await tab.waitText(/\nprior-original\n/);
	await tab.waitText(/\noff-complete\n/);
	const end = Date.now() + 12_000;
	while (Date.now() < end) {
		assert.equal(await tab.p.evaluate("bunix.session.machine.state"), "running");
		await new Promise(resolve => setTimeout(resolve, 250));
	}
	assert.deepEqual(await tab.p.evaluate('bunix.log.filter(line => line.includes("saved ("))'), []);
	assert.equal(await tab.p.evaluate("bunix.session.saveNow(100)"), true);
	await tab.p.evaluate("bunix.session.end()");
	assert.deepEqual(await signatures(tab, path), before, "the disabled session left the stored checkpoint byte-for-byte intact");
	await close(tab);

	tab = await open(true);
	const restarted = await tab.waitRunning();
	assert.equal(restarted.how, "booted");
	assert.equal(restarted.why?.code, "snapshot-old");
	assert.equal(await tab.p.evaluate("bunix.record.id"), id);
	assert.equal(await tab.must("cat /home/user/before-choice /home/user/while-off"), "first\nsecond");
	await tab.waitText(PROMPT);
	await tab.type('X=reenabled; echo again-"$X"');
	await tab.waitText(/\nagain-reenabled\n/);
	await tab.waitFor('bunix.session.machine.state === "parked" && bunix.session.machine.stats?.saved', 120_000);
	await tab.p.evaluate("bunix.session.sleep()");
	await close(tab);

	tab = await open(true);
	assert.equal((await tab.waitRunning()).how, "resumed");
	await tab.type('echo final-"$X"');
	await tab.waitText(/\nfinal-reenabled\n/);
	assert.equal(await tab.must("cat /home/user/before-choice /home/user/while-off"), "first\nsecond");
	console.log("PASS one machine retained its old checkpoint while automation was off, preserved both files and resumed a new checkpoint after re-enable");
} finally {
	await browser?.close().catch(() => {});
	await site.stop();
	drop(dir);
}

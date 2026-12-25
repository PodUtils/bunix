// SPDX-License-Identifier: 0BSD
// Can the kernel reach a save point while a durable flush still waits for delivery?
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";

const url = "/tools/flush-point.js";
const dir = profile("flush-point"), site = await new TestSite(workerSite("flush-point.ts", url)).start();
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site, `globalThis.bunixTest = { session: { auto: false }, machine: { vmWorker: "${url}" } };`);
	await tab.make();
	await tab.waitRunning();
	await tab.must("echo first > /home/user/flush-point && sync");
	await tab.p.evaluate(`const ch = new BroadcastChannel("flush-point");
		ch.onmessage = e => { if (e.data === "armed") globalThis.armed = true; else globalThis.probe = e.data; };
		ch.postMessage("arm");`);
	await tab.waitFor("globalThis.armed", 5000);
	await tab.must("echo second > /home/user/flush-point && sync");
	await tab.waitFor("globalThis.probe", 15000);
	const observation = await tab.p.evaluate<{ inflight: number; commit: boolean; outcome: string }, void>("globalThis.probe");
	console.log(JSON.stringify(observation));
	assert.ok(observation.inflight > 0);
	assert.equal(await tab.must("cat /home/user/flush-point"), "second");
	await tab.p.evaluate("bunix.session.machine.freeze().then(() => bunix.session.machine.resume())");
	console.log("The guest completed a save after the flush.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

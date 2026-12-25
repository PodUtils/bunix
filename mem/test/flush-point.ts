// SPDX-License-Identifier: 0BSD
// Can the kernel reach a save point while a durable flush still waits for delivery?
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";

const url = "/tools/flush-point.js";
const onReturn = process.argv[2] === "return";
if (process.argv.length > (onReturn ? 3 : 2)) throw new Error("use flush-point.ts [return]");
const dir = profile(onReturn ? "flush-return" : "flush-point"), site = await new TestSite(workerSite("flush-point.ts", url)).start();
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	let tab = await Tab.open(browser, site, `globalThis.bunixTest = { session: { auto: false }, machine: { vmWorker: "${url}" } };`);
	await tab.make();
	await tab.waitRunning();
	await tab.must("echo first > /home/user/flush-point && sync");
	if (onReturn) {
		await tab.p.evaluate("bunix.session.sleep()");
		await tab.p.close();
		tab = await Tab.open(browser, site, `
			globalThis.bunixTest = { session: { auto: false }, machine: { vmWorker: "${url}?return" } };
			globalThis.observed = new Promise(resolve => {
				const ch = new BroadcastChannel("flush-point");
				ch.onmessage = e => {
					ch.close();
					globalThis.probe = { ...e.data, active: navigator.userActivation.hasBeenActive };
					resolve(true);
				};
				setTimeout(() => resolve(false), 45000);
			});`);
		// Observe without giving the returned document user activation.
		const cdp = await browser.ctx.newCDPSession(tab.p);
		const { result }: { result: { value?: boolean } } = await cdp.send("Runtime.evaluate", {
			expression: "globalThis.observed", awaitPromise: true, userGesture: false, returnByValue: true,
		});
		assert.equal(result.value, true, "no changed flush after resume");
		assert.equal((await tab.waitRunning()).how, "resumed");
		assert.equal(await tab.p.evaluate("globalThis.probe.active"), false);
	} else {
		await tab.p.evaluate(`const ch = new BroadcastChannel("flush-point");
			ch.onmessage = e => { if (e.data === "armed") globalThis.armed = true; else globalThis.probe = e.data; };
			ch.postMessage("arm");`);
		await tab.waitFor("globalThis.armed", 5000);
		await tab.must("echo second > /home/user/flush-point && sync");
		await tab.waitFor("globalThis.probe", 15000);
	}
	const observation = await tab.p.evaluate<{ inflight: number; commit: boolean; outcome: string }, void>("globalThis.probe");
	console.log(JSON.stringify(observation));
	assert.ok(observation.inflight > 0);
	assert.equal(await tab.must("cat /home/user/flush-point"), onReturn ? "first" : "second");
	await tab.p.evaluate("bunix.session.machine.freeze().then(() => bunix.session.machine.resume())");
	console.log("The guest completed a save after the flush.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

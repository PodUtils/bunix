// SPDX-License-Identifier: 0BSD
// Fail a storage read in the real restore callback. Retry in an ordinary tab.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";

const fault = process.argv[2] ?? "stall-frame";
assert.ok(["stall-frame", "fail-size", "fail-reject"].includes(fault));
const worker = "/tools/pair-worker.js";
const site = await new TestSite(workerSite("pair-worker.ts", worker)).start();
const dir = profile("read-retry-" + fault);
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site);
	await tab.make();
	await tab.waitRunning();
	await tab.must("echo disk > /home/user/read-retry && echo ram > /dev/shm/read-retry && sync");
	await tab.p.evaluate("bunix.session.sleep()");
	await (await browser.ctx.newPage()).goto("data:text/plain,Test");
	await tab.p.close();
	const failed = await Tab.open(browser, site, `
		globalThis.bunixTest = { machine: { vmWorker: "${worker}?${fault}" } };
		globalThis.replies = [];
		globalThis.Worker = class extends Worker {
			constructor(...args) {
				super(...args);
				this.addEventListener("message", ({ data }) => {
					if (data?.t === "boot") replies.push({ ok: data.ok, resume: data.resume, code: data.error?.code });
				});
			}
		};`);
	await failed.waitFor("replies.length > 0");
	const replies = await failed.p.evaluate("replies");
	console.log(JSON.stringify(replies));
	assert.deepEqual(replies, [{ ok: false, resume: false, code: "disk-failed" }]);
	await failed.waitView("problem");
	await failed.p.close();
	const again = await Tab.open(browser, site);
	assert.equal((await again.waitRunning()).how, "resumed");
	assert.equal(await again.must("cat /home/user/read-retry /dev/shm/read-retry"), "disk\nram");
	console.log("The retry resumed with the disk and memory markers.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

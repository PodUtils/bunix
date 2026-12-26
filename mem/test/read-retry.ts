// SPDX-License-Identifier: 0BSD
// Fail a storage read in the real restore callback. Retry in an ordinary tab.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";

const fault = process.argv[2] ?? "stall-frame";
assert.ok(["stall-frame", "fail-size", "fail-reject", "once-frame", "once-meta"].includes(fault));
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
	const attempt = await Tab.open(browser, site, `
		globalThis.bunixTest = { machine: { vmWorker: "${worker}?${fault}" } };
		globalThis.replies = [];
		globalThis.changedReads = [];
		globalThis.Worker = class extends Worker {
			constructor(...args) {
				super(...args);
				this.addEventListener("message", ({ data }) => {
					if (data?.t === "log" && data.msg?.startsWith("test changed one RAM ")) changedReads.push(data.msg);
					if (data?.t === "boot") replies.push(data.ok ? { ok: true } : { ok: false, resume: data.resume, code: data.error?.code });
				});
			}
		};`);
	await attempt.waitFor("replies.length > 0");
	const replies = await attempt.p.evaluate("replies");
	console.log(JSON.stringify(replies));
	let resumed = attempt;
	if (fault === "once-frame" || fault === "once-meta") {
		const part = fault === "once-frame" ? "frame" : "metadata";
		assert.deepEqual(await attempt.p.evaluate("changedReads"), [`test changed one RAM ${part} read`]);
		assert.deepEqual(replies, [{ ok: true }]);
	} else {
		assert.deepEqual(replies, [{ ok: false, resume: false, code: "disk-failed" }]);
		await attempt.waitView("problem");
		await attempt.p.close();
		resumed = await Tab.open(browser, site);
	}
	assert.equal((await resumed.waitRunning()).how, "resumed");
	assert.equal(await resumed.must("cat /home/user/read-retry /dev/shm/read-retry"), "disk\nram");
	console.log("The guest resumed with the disk and memory markers.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

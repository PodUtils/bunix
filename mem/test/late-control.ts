// SPDX-License-Identifier: 0BSD
// Keep the original readiness promise until a late control service responds.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";

const mode = process.argv[2] ?? "late";
if (!["late", "absent", "close"].includes(mode)) throw new Error("use late, absent or close");
const url = "/tools/late-control.js";
const dir = profile("control-" + randomUUID()), site = await new TestSite(workerSite("late-control.ts", url)).start();
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site, `globalThis.bunixTest = { session: { auto: false }, machine: { vmWorker: "${url}?${mode}" } };`);
	await tab.make();
	assert.equal((await tab.waitRunning()).how, "booted");
	assert.ok(site.asked.includes(url));
	if (mode === "late") {
		await tab.p.evaluate("bunix.session.machine.ready");
		await tab.waitFor("bunix.record.state === 'ready' && bunix.record.visits.started > 0", 60_000);
		assert.equal(await tab.must("echo ready"), "ready");
		console.log("PASS cold boot, control service after 65 seconds, release proof and command");
	} else {
		const error = await tab.p.evaluate(`(async () => {
			const m = bunix.session.machine, ready = m.ready;
			${mode === "close" ? "m.close();" : ""}
			return await ready.then(() => "", e => e.message);
		})()`);
		assert.match(String(error), mode === "close" ? /the machine is closed/ : /no terminal server.*within 90000 ms/);
		console.log("PASS", mode, error);
	}
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

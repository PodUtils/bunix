// SPDX-License-Identifier: 0BSD
// Deliver the control-service reply after the first park on an untouched return.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite, visit } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";
import { killAfter } from "./kill-deadline.ts";
import { shellReply } from "./shell-reply.ts";

const holdReply = process.argv[2] === "--hold-reply";
if (process.argv.length > (holdReply ? 3 : 2)) throw new Error("use --hold-reply for the control");
const worker = "/tools/wake-source.js";
const dir = profile("late-resume"), site = await new TestSite(workerSite("wake-source.ts", worker)).start();
let browser = await Chrome.launch(dir);
try {
	let tab = await Tab.open(browser, site);
	await tab.make();
	await tab.waitRunning();
	await tab.waitText(/user@[\w-]+:~\$/);
	await shellReply(tab, "P=kept; echo disk >marker; sync; echo ready-$P", "ready-kept");
	await tab.p.evaluate("bunix.session.sleep()");
	await (await browser.ctx.newPage()).goto("data:text/plain,Test");
	await tab.p.close();

	// Delay only delivery to the page. The guest and the save planner keep running.
	tab = await Tab.open(browser, site, `globalThis.bunixTest = { machine: { vmWorker: "${worker}" } };
		const handler = Object.getOwnPropertyDescriptor(Worker.prototype, "onmessage");
		Object.defineProperty(Worker.prototype, "onmessage", { ...handler, set(callback) {
			handler.set.call(this, event => {
				if (event.data?.t === "user" && !event.data.error)
					globalThis.deliverReady = () => callback.call(this, event);
				else callback.call(this, event);
			});
		}});`);
	assert.equal((await tab.waitRunning()).how, "resumed");
	await tab.waitFor("typeof deliverReady === 'function' && bunix.session.machine.state === 'parked'", 35_000);
	if (!holdReply) await tab.p.evaluate("deliverReady()");
	const start = performance.now();
	let trace: string[] = [], killMs = 0;
	await killAfter(1000, () => tab.p.evaluate<string[], void>('bunix.log.filter(line => line.includes("wake-source "))'),
		sample => { trace = sample; }, () => {
			killMs = Math.round(performance.now() - start);
			browser.kill("browser");
		});
	console.log(JSON.stringify({ holdReply, killMs, trace }));
	await browser.gone();
	await browser.close();
	browser = await Chrome.launch(dir);
	tab = await visit(browser, site);
	const report = await tab.waitRunning(), file = await tab.must("cat /home/user/marker");
	console.log(JSON.stringify({ how: report.how, why: report.why?.code, file }));
	assert.equal(file, "disk");
	assert.equal(report.how, "resumed");
	await shellReply(tab, "echo retained-$P", "retained-kept");
	assert.ok(trace.some(line => line.includes("wake-source park at")));
	assert.ok(!trace.some(line => line.includes("thaw message=exec/resume")), "the late resume check woke the guest");
} finally {
	await browser.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

// SPDX-License-Identifier: 0BSD
// node mem/test/return-close.ts close|reload|kill PHASE [ROUNDS]
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";

const [way, phase, count = "1"] = process.argv.slice(2), rounds = Number(count);
if (!["close", "reload", "kill"].includes(way!) ||
	!["sealed", "body-write", "body-flush", "head-write", "head-flush", "published"].includes(phase!) ||
	!Number.isSafeInteger(rounds) || rounds < 1) throw new Error("use close, reload or kill, a save phase and a positive round count");

const worker = "/tools/pair-worker.js";
const options = workerSite("pair-worker.ts", worker);
let gate: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let release: (() => void) | undefined;
const site = await new TestSite({ first(req, res, path) {
	if (path !== "/tools/pair-stop/" + phase) return options.first!(req, res, path);
	if (!gate) { res.writeHead(409).end(); return true; }
	release = () => res.writeHead(200, { "cache-control": "no-store" }).end();
	gate.resolve();
	return true;
} }).start();
const dir = profile("pair-" + randomUUID());
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const keeper = await browser.ctx.newPage();
	await keeper.goto("data:text/plain,Test%20in%20progress");
	const cdp = await browser.ctx.newCDPSession(keeper);
	await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(site.url).origin, quotaSize: 1_500_000_000 });
	let tab = await Tab.open(browser, site);
	await tab.waitView("setup");
	await tab.p.evaluate("void bunix.first()");
	await tab.waitRunning();
	for (let i = 0; i < rounds; i++) {
		const marker = randomUUID();
		await tab.must(`echo ${marker} > /home/user/pair-file && echo ${marker} > /dev/shm/pair-ram && sync`);
		await tab.p.evaluate("bunix.session.sleep()");
		await tab.p.close();
		gate = Promise.withResolvers<void>();
		// Only the first document in this tab uses the worker with the stop.
		const script = `if (!sessionStorage.pairTried) {
			sessionStorage.pairTried = "1";
			globalThis.bunixTest ??= {};
			bunixTest.machine = { ...bunixTest.machine, vmWorker: "${worker}?phase=${phase}" };
		}`;
		tab = await Tab.open(browser, site, script);
		const stop = AbortSignal.timeout(45_000);
		await Promise.race([gate.promise, new Promise<never>((_, reject) =>
			stop.addEventListener("abort", () => reject(new Error("first save did not reach " + phase)), { once: true }))]);
		// Playwright evaluate grants user activation. Inspect this document without it.
		const observer = await browser.ctx.newCDPSession(tab.p);
		const inspected: { result: { value: { active: boolean; how: string } } } = await observer.send("Runtime.evaluate", {
			expression: "({ active: navigator.userActivation.hasBeenActive, how: bunix.session.how })",
			userGesture: false, returnByValue: true,
		});
		assert.deepEqual(inspected.result.value, { active: false, how: "resumed" });
		const asked = browser.asked;
		if (way === "reload") await tab.p.reload();
		else if (way === "kill") {
			browser.kill("browser");
			await browser.gone();
			await browser.close();
		} else {
			const closed = tab.p.waitForEvent("close", { timeout: 15_000 });
			await tab.p.close({ runBeforeUnload: true });
			await closed;
		}
		release?.();
		release = undefined;
		gate = undefined;
		if (way === "kill") {
			browser = await Chrome.launch(dir);
			await (await browser.ctx.newPage()).goto("data:text/plain,Test%20in%20progress");
		}
		if (way !== "reload") tab = await Tab.open(browser, site);
		const result = await tab.waitRunning();
		const file = await tab.must("cat /home/user/pair-file");
		console.log(JSON.stringify({ way, phase, round: i + 1, how: result.how, why: result.why, file: file === marker, dialogs: browser.asked - asked }));
		assert.equal(file, marker);
		assert.equal(result.how, "resumed");
		assert.equal(await tab.must("cat /dev/shm/pair-ram"), marker);
	}
} finally {
	release?.();
	await browser?.close();
	await site.stop();
	rmSync(dir, { force: true, recursive: true });
}

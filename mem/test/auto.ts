// SPDX-License-Identifier: 0BSD
// The policy in a real page: a hidden page compacts by itself when the guest
// is quiet, and not while the guest works or while a program of the host runs.
// Also: input wakes a suspended machine, and an early return cancels a freeze.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Browser, WORK } from "./browser.ts";
import { serve } from "./serve.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
rmSync(`${WORK}/auto`, { recursive: true, force: true });
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
const b = await Browser.launch("auto");
try {
	const page = b.ctx.pages()[0]!;
	await page.goto(`http://127.0.0.1:${s.port}/index.html?mem=256&manual`);
	await page.evaluate("start({ policy: { whenHidden: 'compact', everyHiddenMs: 1000, bigGain: 1e12, quietHiddenMs: 2000, whenVisible: false }, everyMs: 500 }).then(() => 0)");
	const run = (c: string) => page.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<{ stdout: string }> } }).machine.exec(c).then((r) => r.stdout), c);
	const n = () => page.evaluate("machine.compactions") as Promise<number>;
	const hide = (v: string) => page.evaluate(`Object.defineProperty(document, "visibilityState", { value: "${v}", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); 0`);
	const fill = () => run("cat $(find /usr -type f) >/dev/null; echo ok");

	assert.equal(await fill(), "ok\n");
	await sleep(4000);
	assert.equal(await n(), 0, "a visible page with whenVisible: false does nothing");
	await page.evaluate("void (window.long = machine.exec('sleep 6; echo done'))");
	await hide("hidden");
	await sleep(4500);
	assert.equal(await n(), 0, "a program of the host runs");
	assert.equal(await page.evaluate("long.then((r) => r.stdout)"), "done\n");
	await run("(while :; do :; done) >/dev/null 2>&1 & echo $! >/run/loop");
	await sleep(5000);
	assert.equal(await n(), 0, "the guest is busy");
	await run("kill $(cat /run/loop)");
	for (let i = 0; i < 40 && !(await n()); i++) await sleep(250);
	assert.equal(await n(), 1, "a quiet guest on a hidden page is compacted");
	await sleep(4000);
	assert.equal(await n(), 1, "without a gain there is no second compaction");
	assert.equal(await run("echo $((6*7))"), "42\n");

	// Hidden for long: the machine leaves RAM, and it is back when the page is.
	await page.evaluate("machine.policy.suspendAfterMs = 3000; 0");
	for (let i = 0; i < 60 && (await page.evaluate("machine.state")) !== "suspended"; i++) await sleep(250);
	assert.equal(await page.evaluate("machine.state"), "suspended");
	await sleep(1000);
	assert.equal(await page.evaluate("machine.state"), "suspended");
	await hide("visible");
	await page.waitForFunction("machine.state === 'running'", null, { timeout: 15_000 });
	assert.equal(await run("echo $((6*7))"), "42\n");

	await page.evaluate("machine.suspend().then(() => 0)");
	assert.equal(await page.evaluate("machine.state"), "suspended");
	await page.evaluate("machine.write('echo woke-$((40+2))\\n')");
	await page.waitForFunction("window.text.includes('woke-42')", null, { timeout: 15_000 });
	assert.equal(await page.evaluate("machine.state"), "running");

	// Back before the save is complete: the guest goes on in RAM.
	assert.equal(await fill(), "ok\n");
	const r = await page.evaluate("(async () => { const p = machine.freeze().then(() => 'frozen', (e) => e.message); await new Promise((r) => setTimeout(r, 25)); await machine.resume(); return [await p, machine.state]; })()") as string[];
	console.log("early return:", r);
	assert.equal(r[1], "running");
	assert.equal(await run("echo $((6*7))"), "42\n");
	console.log("PASS the policy, the wake by input, and the early return");
} catch (e) {
	console.log(e);
	console.log(String(await b.ctx.pages()[0]!.evaluate("JSON.stringify(events).slice(-3000)").catch(String)));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
}

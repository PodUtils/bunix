// SPDX-License-Identifier: 0BSD
// A request for fewer CPUs must leave every task runnable in the original guest.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import type { Machine } from "../src/machine.ts";
import { Browser, WORK } from "./browser.ts";
import { serve } from "./serve.ts";

const site = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
const profile = `topology-${process.pid}`, browser = await Browser.launch(profile);
try {
	const page = browser.ctx.pages()[0]!;
	async function open(cpus: number): Promise<string> {
		await page.goto(`http://127.0.0.1:${site.port}/index.html?mem=384&cpus=${cpus}`);
		await page.waitForFunction("window.failed || window.machine?.state === 'running'", null, { timeout: 100_000 });
		return page.evaluate("window.failed ?? machine.report.how");
	}
	const run = (script: string) => page.evaluate((c) => (window as unknown as { machine: Machine }).machine.exec(c), script);
	const counts = async () => (await run("cat /run/cpu[0-3]")).stdout.trim().split(/\s+/).map(Number);
	assert.equal(await open(4), "booted");
	assert.equal((await run("cat /sys/devices/system/cpu/online")).stdout.trim(), "0-3");
	for (let cpu = 0; cpu < 4; cpu++) {
		const task = `taskset -c ${cpu} sh -c 'i=0; while true; do i=$((i+1)); echo $i >/run/cpu${cpu}; sleep .1; done' </dev/null >/dev/null 2>&1 &`;
		assert.equal((await run(task)).exitCode, 0);
	}
	await new Promise(r => setTimeout(r, 2000));
	const before = await counts();
	assert.equal(before.length, 4);
	assert.ok(before.every(n => n > 0));
	await page.evaluate("machine.suspend().then(() => 0)");
	assert.match(await open(2), /snapshot-other-cpus/);
	assert.equal(await open(4), "resumed");
	await new Promise(r => setTimeout(r, 1500));
	const after = await counts();
	assert.equal(after.length, 4);
	assert.ok(after.every((n, i) => n > before[i]!));
	assert.equal((await run("echo disk-new > /home/user/cpu-change && sync")).exitCode, 0);
	assert.equal(await page.evaluate("machine.refresh().then(s => s.saved)"), false);
	assert.equal(await open(2), "booted");
	assert.equal(await page.evaluate("machine.report.why.code"), "snapshot-old");
	assert.equal((await run("cat /home/user/cpu-change")).stdout.trim(), "disk-new");
	console.log("PASS stale save booted from the current disk");
	console.log("PASS four tasks continued after a refused CPU change", before, after);
} finally {
	await browser.close();
	await site.close();
	rmSync(`${WORK}/${profile}`, { recursive: true, force: true });
}

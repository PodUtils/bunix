// SPDX-License-Identifier: 0BSD
// Kill the browser after a parked guest wakes and confirms a disk change.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite, visit } from "../../app/test/site.ts";
import { killAfter } from "./kill-deadline.ts";

const delays = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [1, 2, 3, 5];
if (!delays.every(s => Number.isSafeInteger(s) && s > 0 && s <= 60)) throw Error("Use a delay of 1 to 60 seconds.");

async function trial(site: TestSite, seconds: number) {
	const dir = profile("wake-gap-" + seconds);
	let browser: Chrome | undefined;
	try {
		browser = await Chrome.launch(dir);
		const tab = await Tab.open(browser, site);
		await tab.make();
		await tab.waitRunning();
		const mark = randomUUID();
		await tab.must(`echo ${mark} > /dev/shm/gap && echo before > /home/user/gap && sync`);
		await tab.waitFor("bunix.session.machine.state === 'parked'");
		await tab.must(`sleep 0.5 && echo ${mark} > /home/user/gap && sync`);
		const started = performance.now(), running = browser;
		let state = "unknown", killMs = 0;
		await killAfter(seconds * 1000, () => tab.p.evaluate<string, void>("bunix.session.machine.state"),
			value => { state = value; }, () => {
				killMs = Math.round(performance.now() - started);
				running.kill("browser");
			});
		await browser.gone();
		await browser.close();
		browser = await Chrome.launch(dir);
		const next = await visit(browser, site), report = await next.waitRunning();
		const matches = async (path: string) => {
			const read = await next.sh("cat " + path);
			return read.exitCode === 0 && read.stdout.trim() === mark;
		};
		const disk = await matches("/home/user/gap"), ram = await matches("/dev/shm/gap");
		console.log(JSON.stringify({ seconds, killMs, state, how: report.how, why: report.why?.code, disk, ram }));
		return report.how === "resumed" && disk && ram;
	} finally {
		await browser?.close();
		rmSync(dir, { recursive: true, force: true });
	}
}

const site = await new TestSite().start();
try {
	const failed = [];
	for (const seconds of delays) if (!await trial(site, seconds)) failed.push(seconds);
	assert.deepEqual(failed, [], "some wake delays lost the disk change or the running state");
} finally { await site.stop(); }

// SPDX-License-Identifier: 0BSD
// A restored CPU-bound job gets running checkpoints without a key or network traffic.
import assert from "node:assert/strict";
import { Chrome, profile, sleep, Tab, TestSite } from "../../../app/test/site.ts";
import { drop } from "../leftovers.ts";

const site = await new TestSite().start(), dir = profile("busy-resume");
const init = "globalThis.bunixTest = { session: { times: { keepEvery: 6000 } } }";
let browser;
try {
	browser = await Chrome.launch(dir);
	let tab = await Tab.open(browser, site, init);
	await tab.waitView("setup");
	await tab.p.evaluate("void bunix.first()");
	await tab.waitRunning();
	await tab.waitFor("bunix.record.visits.started > 0");
	await tab.must("ip link set dev eth0 down");
	await tab.must(`systemd-run -q --unit=checkpoint-busy --property=RuntimeMaxSec=150 /bin/sh -c '
		i=0; while :; do i=$((i+1)); if [ $((i % 2000)) -eq 0 ]; then echo "$i" >/run/checkpoint-progress; fi; done'`);
	const id = await tab.must("systemctl show checkpoint-busy -p InvocationID --value");
	assert.match(id, /^[0-9a-f]{32}$/);
	const count = () => tab.must("cat /run/checkpoint-progress").then(Number);
	await tab.must("for i in $(seq 100); do test -s /run/checkpoint-progress && exit 0; sleep .1; done; exit 1");
	const before = await count();
	await tab.p.evaluate("bunix.session.sleep()");
	assert.equal(await tab.p.evaluate("bunix.session.state"), "asleep");
	browser.kill("browser");
	await browser.gone();
	await browser.close();

	browser = await Chrome.launch(dir);
	tab = await Tab.open(browser, site, init);
	assert.equal((await tab.waitRunning()).how, "resumed");
	await tab.waitFor("bunix.session.machine.stats?.busy > 0.1 && bunix.session.machine.stats.sessions === 0");
	// Observe the page's own samples. A command here would create a page session.
	const samples = [];
	for (let i = 0; i < 48; i++) {
		samples.push(await tab.p.evaluate(() => {
			const s = bunix.session.machine.stats;
			return { typed: bunix.session.typed, quiet: s.quietSince, network: s.networkSince, parked: bunix.session.machine.state === "parked" };
		}));
		await sleep(500);
	}
	const saves = await tab.p.evaluate(() => bunix.log.filter(line => line.includes("saved (keep)")));
	const after = await count();
	assert.equal(await tab.must("systemctl show checkpoint-busy -p InvocationID --value"), id);
	assert.ok(after > before, "the restored job made progress");
	assert.ok(samples.every(s => !s.typed && !s.parked && s.network === null), "no input, park or network transfer");
	assert.ok(samples.every(s => s.quiet === null), "no quiet sample could qualify the guest for a save");
	assert.ok(saves.length >= 2, `expected periodic running checkpoints, got ${JSON.stringify(saves)}`);
	console.log(`PASS ${saves.length} running checkpoints in ${samples.length} samples. The original job advanced from ${before} to ${after}.`);
} finally {
	await browser?.close();
	await site.stop();
	drop(dir);
}

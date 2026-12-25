// SPDX-License-Identifier: 0BSD
// Run with the site and browser settings used by app/test/again.ts.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, PROMPT, Tab, TestSite, visit } from "../../app/test/site.ts";

const site = await new TestSite().start(), dir = profile("repark");
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	const tab = await Tab.open(browser, site, "globalThis.bunixTest = { session: { auto: false } };");
	await tab.make();
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	await tab.waitFor("bunix.record.visits.started > 0");
	await tab.type("P=before; echo first-park");
	await tab.waitText(/\nfirst-park\n/);
	await tab.p.evaluate("bunix.session.keep('park')");
	await tab.p.evaluate(`(() => {
		const session = bunix.session, host = session.o.host;
		const now = host.now.bind(host), every = host.every.bind(host);
		// Only the page clock advances. Deliver its next network timer after the second park.
		host.now = () => now() + 360000;
		host.every = (ms, fn) => {
			if (ms !== 3000) return every(ms, fn);
			globalThis.expireNetworkTimer = fn;
			return () => {};
		};
		const machine = session.machine, exec = machine.exec.bind(machine);
		globalThis.networkCalls = [];
		machine.exec = program => {
			if (program?.args?.at(-1) === "resume") networkCalls.push(machine.state);
			return exec(program);
		};
	})()`);
	await tab.type("P=repark; echo retained >wake-file; sync; echo second-park");
	await tab.waitText(/\nsecond-park\n/);
	await tab.waitFor("typeof expireNetworkTimer === 'function'");
	await tab.p.evaluate("bunix.session.keep('park')");
	// The read-only stats request takes its turn behind the network check.
	await tab.p.evaluate("expireNetworkTimer(); bunix.session.work('stats')");
	const result = await tab.p.evaluate("({ state: bunix.session.machine.state, networkCalls })");
	console.log(JSON.stringify(result));
	assert.deepEqual(result, { state: "parked", networkCalls: [] });
	browser.kill("browser");
	await browser.gone();
	await browser.close();
	browser = await Chrome.launch(dir);
	const next = await visit(browser, site), report = await next.waitRunning();
	assert.equal(report.how, "resumed");
	await next.type("echo result-$P; cat wake-file");
	await next.waitText(/\nresult-repark\nretained\n/);
	console.log("The shell and file survived the browser kill after the second park.");
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

// SPDX-License-Identifier: 0BSD
// Observe an untouched return past the first park. Kill one second after a wake.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Chrome, profile, sleep, Tab, TestSite, visit } from "../../app/test/site.ts";
import { workerSite } from "./review/checkpoint-site.ts";

import { shellReply } from "./shell-reply.ts";

const rounds = Number(process.argv[2] ?? 4), windowMs = 25_000;
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 60) throw Error("Use 1 to 60 returns.");
const worker = "/tools/wake-source.js", site = await new TestSite(workerSite("wake-source.ts", worker)).start();
const dir = profile("quiet-return");
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	let tab = await Tab.open(browser, site);
	await tab.make();
	await tab.waitRunning();
	await tab.waitText(/user@[\w-]+:~\$/);
	for (let i = 1; i <= rounds; i++) {
		await shellReply(tab, `P=${i}; echo ${i} > quiet-file; sync; echo ready-$P`, `ready-${i}`);
		await tab.p.evaluate("bunix.session.sleep()");
		const keeper = await browser.ctx.newPage();
		await keeper.goto("data:text/plain,Test");
		await tab.p.close();
		tab = await Tab.open(browser, site, `globalThis.bunixTest = { machine: { vmWorker: "${worker}" } };`);
		const cdp = await browser.ctx.newCDPSession(tab.p);
		type Observation = { how?: string; active: boolean; state?: string; trace: string[] };
		const sample = async (): Promise<Observation> => {
			const reply: { result: { value: Observation } } = await cdp.send("Runtime.evaluate", {
				expression: `({ how: globalThis.bunix?.session?.how, active: navigator.userActivation.hasBeenActive,
					state: globalThis.bunix?.session?.machine?.state,
					trace: (globalThis.bunix?.log ?? []).filter(l => l.includes("wake-source ")) })`,
				userGesture: false, returnByValue: true,
			});
			return reply.result.value;
		};
		let firstPark = 0, wake = "";
		let observed: Observation;
		const started = performance.now();
		for (;;) {
			observed = await sample();
			assert.equal(observed.active, false);
			const at = performance.now(), index = observed.trace.findIndex(l => l.includes("wake-source park at"));
			if (index >= 0) {
				firstPark ||= at;
				wake = observed.trace.slice(index + 1).find(l => l.includes("wake-source thaw ")) ?? "";
				if (wake || at - firstPark >= windowMs) break;
			}
			assert.ok(at - started < 120_000, "the untouched guest did not park with the trace worker");
			await sleep(50);
		}
		assert.equal(observed.how, "resumed");
		if (wake) await sleep(1000);
		browser.kill("browser");
		console.log(JSON.stringify({ round: i, wake, observedMs: Math.round(performance.now() - firstPark), ...observed }));
		await browser.gone();
		await browser.close();
		browser = await Chrome.launch(dir);
		tab = await visit(browser, site);
		const result = await tab.waitRunning();
		await tab.waitText(/user@[\w-]+:~\$/);
		assert.equal(result.how, "resumed");
		await shellReply(tab, "echo shell-$P; cat quiet-file", `shell-${i}\n${i}`);
		console.log(`Return ${i} kept the shell and file.`);
	}
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

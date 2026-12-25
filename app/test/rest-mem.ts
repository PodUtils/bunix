// SPDX-License-Identifier: 0BSD
// Memory of the page's processes after a start from the disk that nobody touches: 15, 30, 60 and 90 s after the prompt.
import { Chrome } from "./chrome.ts";
import { profile, PROMPT, sleep, Tab, TestSite } from "./site.ts";

const s = await new TestSite().start(), dir = profile("rest-mem");
let b = await Chrome.launch(dir), t = await Tab.open(b, s);
await t.waitView("setup");
await t.p.evaluate("void bunix.first()");
await t.waitRunning();
await t.waitText(PROMPT);
await t.waitFor("bunix.session.machine?.state === 'parked' && bunix.session.machine.stats.offline", 180_000);
for (let i = 0; i < Number(process.env.ROUNDS ?? 3); i++) {
	await t.p.click("#m-off");
	await t.p.click("#ask-yes");
	await t.waitView("off", 60_000);
	await b.close();
	b = await Chrome.launch(dir);
	t = await Tab.open(b, s);
	const { how } = await t.mayStartAnew("the user turned it off"), l: string[] = [];
	await t.waitText(PROMPT);
	const t0 = Date.now();
	for (const at of [15, 30, 60, 90]) {
		await sleep(t0 + at * 1000 - Date.now());
		const big = b.processes().filter((p) => p.type === "renderer").reduce((n, p) => n + p.own, 0);
		l.push(`${at} s ${Math.round(big)} MiB ${await t.p.evaluate("bunix.session.machine.state")}`);
	}
	// A key, and the time after it.
	await t.type("echo x");
	await sleep(15_000);
	l.push(`15 s after a key ${Math.round(b.processes().filter((p) => p.type === "renderer").reduce((n, p) => n + p.own, 0))} MiB ${await t.p.evaluate("bunix.session.machine.state")}`);
	console.log(`${s.site.build} ${how}: ${l.join("; ")}; ${(await t.report()).log.filter((x) => /saved \(/.test(x)).join(" | ")}`);
}
await b.close();
await s.stop();
process.exit(0);

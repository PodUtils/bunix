// SPDX-License-Identifier: 0BSD
// The memory of the page: all processes of the browser together, above the
// same browser with an empty page: anonymous memory on Linux, the private
// working set on Windows.
//   node test/memory.ts

import { Chrome, profile, PROMPT, sleep, Tab, TestSite } from "./site.ts";

const s = await new TestSite().start(), b = await Chrome.launch(profile("memory"));
const mib = (): number => b.processes().reduce((n, p) => n + p.own, 0);
let base = 0;
const row = async (what: string, wait = 5000) => {
	await sleep(wait);
	const m = mib();
	base ||= m;
	console.log(`${what.padEnd(48)} ${(m - base).toFixed(0).padStart(5)} MiB above the empty page (${m.toFixed(0)})`);
};
try {
	await row("an empty page", 3000);
	const t = await Tab.open(b, s, "globalThis.bunixTest = { machine: { policy: false }, session: { keep: { visibleMs: 1e12 } } }");
	await t.waitView("setup");
	await t.p.evaluate("void bunix.first()");
	await t.waitRunning();
	await t.waitText(PROMPT);
	for (;;) {
		const i = await t.p.evaluate("bunix.session.machine.stats?.image") as { chunks: number; total: number } | undefined;
		if (i && i.chunks === i.total) break;
		await sleep(500);
	}
	await row("at the prompt", 15_000);
	await t.must("cat $(find /usr -xdev -type f) | cksum; head -c 200000000 /dev/zero | tr '\\0' x >/home/user/big; cksum </home/user/big; rm /home/user/big; sync", "root", 400_000);
	await row("after a read of all of /usr and a file of 200 MB");
	await t.p.evaluate("bunix.session.machine.compact().then(() => 0)");
	await row("after the page gave the memory back");
	const c = await t.p.evaluate("bunix.session.machine.lastCompaction") as { ms: number; freeze: { bytes: number } };
	console.log(`the pause for it: ${c.ms.toFixed(0)} ms, ${(c.freeze.bytes / 1e6).toFixed(0)} MB on the drive`);
	await t.p.evaluate("bunix.session.sleep()");
	await row("while the machine sleeps");
	const t0 = Date.now();
	await t.p.evaluate("bunix.session.wake()");
	await t.must("true");
	console.log(`awake after ${Date.now() - t0} ms`);
	await row("awake again");
	console.log((await t.report()).bar.replace(/\s+/g, " "));
} finally {
	await b.close();
	await s.stop();
}

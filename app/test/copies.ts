// SPDX-License-Identifier: 0BSD
// Start many copies of the golden machine, each as a new user does, and look
// at each one. A golden machine can be good in one copy and bad in the next.
//   node test/copies.ts [COUNT] [SYSTEM]      (default: 20, the first system)
import { faults, GuestOps } from "../src/guest-ops.ts";
import { packages } from "../systems.ts";
import { rmSync } from "node:fs";
import { Chrome, profile, Tab, TestSite } from "./site.ts";

const count = Number(process.argv[2] ?? 20), all = packages(), p = process.argv[3] ? all.find((x) => x.id === process.argv[3])! : all[0]!;
const names = new Set<string>(), ms: number[] = [];
let bad = 0;
for (let i = 1; i <= count; i++) {
	const dir = profile("copies"), s = await new TestSite().start(), b = await Chrome.launch(dir);
	try {
		const t = await Tab.open(b, s);
		await t.waitView("setup");
		await t.p.evaluate(`(() => { const s = document.getElementById("system"); s.value = ${JSON.stringify(p.id)}; s.onchange(); })()`);
		const t0 = Date.now();
		await t.p.evaluate("void bunix.first()");
		const r = await t.waitRunning();
		await t.waitText(/[$#%] ?$/);
		ms.push(Date.now() - t0);
		if (r.how !== "source") throw new Error(`the golden machine is not used: ${r.log.join("\n")}`);
		const state = await new GuestOps(p.system.agent, (file, args, timeout) => t.exec(file, args, "root", timeout)).ready();
		if (!state.ok) throw new Error(faults(state));
		if (p.build.copy) await t.must(p.build.copy);
		const name = await t.must("cat /etc/machine-id /etc/hostname /proc/sys/kernel/random/boot_id; cat /sys/class/net/*/address | sort | tail -n 1");
		for (const n of name.split("\n")) if (names.has(n)) throw new Error(`two copies have ${n}`);
		else names.add(n);
	} catch (e) {
		bad++;
		console.log(`copy ${i}: ${(e as Error).message.slice(0, 600)}`);
	} finally {
		await b.close();
		await s.stop();
	}
	rmSync(dir, { recursive: true, force: true });
}
ms.sort((a, b) => a - b);
console.log(`${bad ? "FAIL" : "PASS"} copies: ${count - bad} of ${count} are good, ${ms[ms.length >> 1]} ms from the click to the prompt (${ms[0]} to ${ms.at(-1)})`);
process.exit(bad ? 1 : 0);

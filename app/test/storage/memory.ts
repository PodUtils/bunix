// SPDX-License-Identifier: 0BSD
// Does the system work with little memory? Start it with each size, and run
// the usual programs. The numbers say what a dialog can offer.
//
//   node app/test/storage/memory.ts [MIB...]

import { rmSync } from "node:fs";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";

const sizes = process.argv.slice(2).map(Number), s = await new TestSite().start();
for (const mib of sizes.length ? sizes : [256, 512]) {
	const dir = profile(`memory-${mib}`), b = await Chrome.launch(dir), t = await Tab.open(b, s);
	try {
		await t.waitView("front");
		await t.p.click("#start");
		await t.waitRunning();
		await t.waitText(PROMPT);
		const t0 = Date.now();
		// The order returns when the old machine stops. Wait for the new one.
		await t.p.evaluate(`globalThis.old = bunix.session.machine, bunix.session.restart(${mib})`);
		await t.p.waitForFunction("bunix.session.machine && bunix.session.machine !== old && bunix.session.state === 'running'", null, { timeout: 60_000 });
		const free = await t.must("free -m | sed -n 2,3p; systemctl is-system-running --wait || true", "root", 120_000);
		console.log(`${mib} MiB: restart ${Date.now() - t0} ms; ${free.split("\n").map((l) => l.replace(/\s+/g, " ")).join(" | ")}`);
		for (const [what, cmd] of Object.entries({
			"apt-get update": "apt-get update 2>&1 | tail -2; du -sm /var/lib/apt/lists | cut -f1; time apt-cache gencaches",
			"python": "python3 -c 'print(sum(i*i for i in range(10**6)))' 2>&1 | tail -1",
			"fill the page cache": "cat /usr/bin/* /usr/lib/*/*.so* > /dev/null 2>&1; echo $?",
			// Real pages with content that does not compress to nothing.
			"a program that holds 120 MB": "python3 -c 'import os; b=[os.urandom(1<<20) for _ in range(120)]; print(len(b))' 2>&1 | tail -1",
			"a program that holds 240 MB": "python3 -c 'import os; b=[os.urandom(1<<20) for _ in range(240)]; print(len(b))' 2>&1 | tail -1; echo ${PIPESTATUS[0]}",
			"the system after it": "systemctl is-system-running; systemctl --failed --no-legend | wc -l",
		})) {
			const t1 = Date.now(), r = await t.sh(`bash -c ${JSON.stringify(cmd.replace(/\$/g, "\\$"))}`, "root", 60_000).catch((e) => ({ stdout: String(e), stderr: "", exitCode: -1 }));
			console.log(`  ${what}: ${Date.now() - t1} ms, exit ${r.exitCode}: ${`${r.stdout}${r.stderr}`.trim().split("\n").join(" | ").slice(0, 160)}`);
		}
		console.log(`  at the end: ${(await t.must("free -m | sed -n 2,3p; dmesg | grep -ci 'out of memory' || true")).replace(/\s+/g, " ")}`);
	} catch (e) {
		console.log(`${mib} MiB FAILED: ${(e as Error).message.slice(0, 400)}`);
	} finally {
		await b.close();
		rmSync(dir, { recursive: true, force: true });
	}
}
await s.stop();

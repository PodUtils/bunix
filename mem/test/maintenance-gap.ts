// SPDX-License-Identifier: 0BSD
// Kill the browser after a maintenance request wakes a parked guest.
import { main } from "../../app/test/case.ts";
import { PROMPT } from "../../app/test/site.ts";
import { killAfter } from "./kill-deadline.ts";

const delays = [1, 2, 3, 5];
const each = Number(process.env.EACH ?? 10);
if (!Number.isSafeInteger(each) || each < 1 || each > 100) throw Error("Use 1 to 100 rounds.");

await main({ kills: { async run(x) {
	let tab = await x.first();
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	await tab.waitFor("bunix.session.machine.stats?.offline", 180_000);
	const lost = delays.map(() => 0), files: string[] = [], values: number[] = [];
	let safe = 0, failed = 0;
	for (let i = 0; i < delays.length * each; i++) {
		const slot = i % delays.length, seconds = delays[slot]!, value = 1000 + i;
		files.push("k" + i);
		values.push(value);
		await tab.type(`P=${value}; echo ${value} >k${i}; sync; echo ok${i}`);
		await tab.waitText(new RegExp(`\nok${i}\n`));
		await tab.waitFor("bunix.session.machine.state === 'parked'", 20_000);
		await tab.p.evaluate(`globalThis.maintenance = "pending"; void bunix.session.machine.exec({ file: "/bin/sh", args: ["-c",
			"rm -f /var/lib/podos/maintained; systemctl start guest-maintenance.service"], user: "root", timeout: 20000 }).then(r => globalThis.maintenance = r.exitCode === 0 ? "done" : "failed", () => globalThis.maintenance = "failed")`);
		await tab.waitFor("bunix.session.machine.state !== 'parked'", 5000);
		const start = performance.now();
		let killMs = 0, sampledMs = 0, last = { state: "unknown", maintenance: "unknown" };
		await killAfter(seconds * 1000,
			() => tab.p.evaluate<typeof last, void>("({ state: bunix.session.machine.state, maintenance: globalThis.maintenance })"),
			sample => { last = sample; sampledMs = Math.round(performance.now() - start); },
			() => { killMs = Math.round(performance.now() - start); x.b.kill("browser"); });
		if (last.maintenance === "failed" || last.maintenance === "unknown") failed++;
		await x.b.gone();
		await x.b.close();
		await x.browser();
		tab = await x.tab();
		const r = await tab.waitRunning();
		await tab.waitText(PROMPT);
		// A prior answer can still be on the restored screen.
		await tab.type(`echo it${i}-$P-`);
		const screen = await tab.waitText(new RegExp(`\nit${i}-[0-9]*-\n`));
		const shell = screen.includes(`\nit${i}-${value}-\n`);
		const disk = await tab.sh("cd /home/user && cat " + files.join(" "));
		const kept = disk.exitCode === 0 && disk.stdout.trim() === values.join("\n");
		if (kept) safe++;
		if (!shell) lost[slot]!++;
		console.log(JSON.stringify({ i, seconds, sampledMs, killMs, ...last, how: r.how, why: r.why?.code, shell, kept }));
	}
	console.log(JSON.stringify({ delays, each, lost, safe, failed }));
	x.eq(failed, 0, "failed or unobserved maintenance requests");
	x.eq(safe, files.length, "synced files");
	x.eq(lost, delays.map(() => 0), "lost shells");
} } });

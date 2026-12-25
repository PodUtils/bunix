// SPDX-License-Identifier: 0BSD
// Kill the browser after a maintenance request wakes a parked guest.
import { main } from "../../app/test/case.ts";
import { PROMPT, sleep } from "../../app/test/site.ts";

const delays = [1, 2, 3, 5];
const each = Number(process.env.EACH ?? 10);
if (!Number.isSafeInteger(each) || each < 1 || each > 100) throw Error("Use 1 to 100 rounds.");

await main({ kills: { async run(x) {
	let tab = await x.first();
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	await tab.waitFor("bunix.session.machine.stats?.offline", 180_000);
	const lost = delays.map(() => 0), files: string[] = [], values: number[] = [];
	let safe = 0;
	for (let i = 0; i < delays.length * each; i++) {
		const slot = i % delays.length, seconds = delays[slot]!, value = 1000 + i;
		files.push("k" + i);
		values.push(value);
		await tab.type(`P=${value}; echo ${value} >k${i}; sync; echo ok${i}`);
		await tab.waitText(new RegExp(`\nok${i}\n`));
		await tab.waitFor("bunix.session.machine.state === 'parked'", 20_000);
		await tab.p.evaluate(`void bunix.session.machine.exec({ file: "/bin/sh", args: ["-c",
			"rm -f /var/lib/podos/maintained; systemctl start guest-maintenance.service"], user: "root", timeout: 20000 }).catch(() => {})`);
		await tab.waitFor("bunix.session.machine.state !== 'parked'", 5000);
		await sleep(seconds * 1000);
		x.b.kill("browser");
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
		console.log(JSON.stringify({ i, seconds, how: r.how, why: r.why?.code, shell, kept }));
	}
	console.log(JSON.stringify({ delays, each, lost, safe }));
	x.eq(safe, files.length, "synced files");
	x.eq(lost, delays.map(() => 0), "lost shells");
} } });

// SPDX-License-Identifier: 0BSD
// How large is the gap after Linux was woken by its own work?   node test/gap.ts kills | wakes
//   kills  Linux rests, its daily work wakes it, and the browser is killed 1, 2, 3 or 5 s later, 10 times each, in turns
//   wakes  how often a quiet Linux wakes by itself in ten minutes, after a setup and after a start from the disk
import { main, type Bench } from "./case.ts";
import { own, ready } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";
const V = process.env.VERSION ?? "?", MOMENTS = [1, 2, 3, 5], EACH = Number(process.env.EACH ?? 10), QUIET = Number(process.env.QUIET ?? 600);
const parked = (t: Tab) => t.p.evaluate("bunix.session.machine?.state === 'parked'") as Promise<boolean>;
const until = async (fn: () => Promise<boolean>, ms: number, every = 25) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) if (await fn()) return true; return false; };
const root = (t: Tab, cmd: string) => t.must(cmd);

async function kills(x: Bench): Promise<void> {
	let t = await x.first();
	await t.waitRunning(); await t.waitText(PROMPT); await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
	const lost: Record<number, number> = {}, done: Record<number, number> = {}; let files = 0, all = 0, bad = 0;
	for (let i = 0; i < MOMENTS.length * EACH; i++) {
		const m = MOMENTS[i % MOMENTS.length]!, v = 1000 + i;
		await t.type(`P=${v}; echo ${v} >k${i}; sync; echo ok${i}`); await t.waitText(new RegExp(`\\nok${i}\\n`));
		if (!await until(() => parked(t), 20_000)) { console.log(`GAP ${V} round ${i}: Linux did not rest, not counted`); i--; if (++bad > 8) throw new Error("it never rests"); continue; }
		// Something needs Linux: the page calls it, and it does the small work of each day, which writes to the disk.
		await t.p.evaluate(`void bunix.session.machine.exec({ file: "/bin/sh", args: ["-c", "rm -f /var/lib/podos/maintained; systemctl start guest-maintenance.service"], user: "root", timeout: 20000 }).catch(() => {})`);
		if (!await until(async () => !await parked(t), 5000, 10)) { console.log(`GAP ${V} round ${i}: nothing woke it, not counted`); i--; if (++bad > 8) throw new Error("nothing wakes it"); continue; }
		await sleep(m * 1000);
		x.b.kill("browser"); await x.b.gone(); await x.b.close().catch(() => {}); await x.browser();
		t = await x.tab();
		const r = await t.mayStartAnew("each lost program is counted"); await t.waitText(PROMPT);
		// Its own mark each round: after a return the answer of an earlier round is still on the screen.
		await t.type(`echo it${i}-$P-`); const there = new RegExp(`\\nit${i}-${v}-\\n`).test(await t.waitText(new RegExp(`\\nit${i}-.*-\\n`)));
		const kept = await root(t, `cd /home/user && cat ${Array.from({ length: i + 1 }, (_, k) => `k${k}`).join(" ")} 2>/dev/null | tr '\\n' ' '`) === Array.from({ length: i + 1 }, (_, k) => 1000 + k).join(" ").concat(" ").trim();
		done[m] = (done[m] ?? 0) + 1; lost[m] = (lost[m] ?? 0) + Number(!there); files += Number(kept); all++;
		console.log(`GAP ${V} kill ${m} s after it woke: ${there ? "there" : `LOST (${r.how} ${r.why?.code ?? ""})`}, files ${kept ? "safe" : "NOT SAFE"}`);
	}
	console.log(`GAPS ${V}: ${MOMENTS.map((m) => `${m} s: lost ${lost[m]} of ${done[m]}`).join(", ")}; in all lost ${Object.values(lost).reduce((a, b) => a + b, 0)} of ${all}; files safe ${files} of ${all}`);
}

async function wakes(x: Bench): Promise<void> {
	let t = await x.tab(); await t.waitView("setup");
	await own(t, "summary", "terminal"); await t.p.click("#setup button.main"); await ready(x, t); await t.p.click("#setup button.main");
	await t.waitRunning(); await t.waitText(PROMPT);
	for (const when of ["after setup", "after a start from the disk"]) {
		await t.type("echo quiet"); await t.waitText(/\nquiet\n/); await until(() => parked(t), 30_000);
		const t0 = Date.now(), at: number[] = []; let was = true, open = 0, last = Date.now();
		while (Date.now() - t0 < QUIET * 1000) { const still = await parked(t); if (was && !still) at.push(Date.now() - t0); if (!still) open += Date.now() - last; last = Date.now(); was = still; await sleep(50); }
		console.log(`WAKES ${V} ${when}: ${at.length} in ${QUIET} s, at ${at.map((a) => (a / 1000).toFixed(0)).join(" ")} s; not saved for ${(open / 1000).toFixed(1)} s`);
		console.log(`WAKES ${V} ${when} work: ${String(await root(t, `echo now $(cut -d' ' -f1 /proc/uptime); systemctl list-timers --all --no-legend --no-pager | awk '{print $(NF-1)}' | tr '\\n' ' '; echo; journalctl -b -o short-monotonic --no-pager 2>/dev/null | grep -E 'systemd\\[1\\]: (Starting|Started|Finished|Reached)' | sed 's/^\\[ *//; s/\\] [^ ]* systemd\\[1\\]//' | tail -45 | grep -vE 'slice|socket' | cut -c1-70 | tr '\\n' ';'`)).replaceAll("\n", " / ")}`.slice(0, 3000));
		if (when === "after setup") { await t.p.click("#m-off"); await t.p.click("#ask-yes"); await t.waitView("off", 60_000); await t.p.click("#on"); await t.mayStartAnew("the user turned it off"); await t.waitText(PROMPT); }
	}
}

/** A new Linux after setup, and a user who works a little and rests, again and again: when does the daily work come in Linux's own time, and does Linux wake while nobody touches it? */
async function works(x: Bench): Promise<void> {
	const t = await x.tab(); await t.waitView("setup");
	await own(t, "summary", "terminal"); await t.p.click("#setup button.main"); await ready(x, t); await t.p.click("#setup button.main");
	await t.waitRunning(); await t.waitText(PROMPT);
	let alone = 0; const at: string[] = [];
	for (let i = 0; i < Number(process.env.ROUNDS ?? 14); i++) {
		await t.type(`echo up${i}-$(cut -d' ' -f1 /proc/uptime)-; sleep 1`); const up = /\nup\d+-([\d.]+)-\n/.exec((await t.waitText(new RegExp(`\\nup${i}-[\\d.]+-\\n`))).split(`up${i - 1}-`).pop()!)?.[1] ?? "?";
		if (!await until(() => parked(t), 30_000)) { at.push(`${up}: no rest in 30 s`); continue; }
		let woke = 0; const t0 = Date.now(); let was = true; while (Date.now() - t0 < 20_000) { const still = await parked(t); if (was && !still) { woke++; at.push(`${up}: WOKE after ${Date.now() - t0} ms of rest`); } was = still; await sleep(50); }
		alone += woke;
	}
	console.log(`WORKS ${V}: Linux woke ${alone} times while nobody touched it; ${at.join("; ") || "nothing special"}`);
	console.log(`WORKS ${V} units: ${(await root(t, "cut -d' ' -f1 /proc/uptime; journalctl -b -o short-monotonic --no-pager | grep -E 'guest-maintenance.service|dpkg-db-backup.service|guest-resume.target' | sed 's/^\\[ *//; s/\\] [^ ]* systemd\\[1\\]//' | cut -c1-70")).replaceAll("\n", " / ")}`.slice(0, 1500));
}
await main({ kills: { run: kills }, wakes: { run: wakes }, works: { run: works } });

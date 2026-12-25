// SPDX-License-Identifier: 0BSD
// A run of `e2e.ts leave` hung for 20 minutes after "Stay" had its answer. Which step, and is it the page or the test?   ROUNDS=15 node test/review/stay-hang.ts stay
// The same steps again and again: the browser asks, the user stays, Linux answers, and at once the machine shall take a new worker. With a time limit, and with what the page says of itself.
import { main } from "../case.ts";
import { PROMPT, sleep } from "../site.ts";
const V = process.env.VERSION ?? "?", LIMIT = 25_000;
type Seen = { end: string; first: string; state: string; ms: number; log: string[]; locks: string };
await main({ stay: { async run(x) {
	const t = await x.first();
	await t.waitRunning(); await t.waitText(PROMPT);
	const sum: Record<string, number> = {}; let silent = 0;
	for (let i = 0; i < Number(process.env.ROUNDS ?? 15); i++) {
		await t.type(`Z=${i}; echo stay${i}`); await t.waitText(new RegExp(`\\nstay${i}\\n`));
		x.b.stays = true; const before = x.b.asked;
		await t.p.evaluate("(() => { const m = bunix.session.machine, now = m.saveNow.bind(m); m.saveNow = (ms) => (now(0), m.saveNow = now, false); setTimeout(() => location.reload(), 0); })()");
		for (const end = Date.now() + 10_000; x.b.asked === before && Date.now() < end;) await sleep(20);
		if (x.b.asked === before) { console.log(`HANG ${V} round ${i}: the browser did not ask, not counted`); break; }
		const t0 = Date.now(); await t.type(`echo back${i} $Z`); await t.waitText(new RegExp(`\\nback${i} ${i}\\n`), 30_000); const answer = Date.now() - t0;
		x.b.stays = false;
		const r = await t.p.evaluate(`(async () => {
			const m = bunix.session.machine, t0 = performance.now(), log = [], say = (w) => log.push(Math.round(performance.now() - t0) + " " + w), first = m.state;
			const onState = () => say("state " + m.state), onLog = (e) => say("log " + e.detail); m.addEventListener("state", onState); m.addEventListener("log", onLog);
			let end = "", suspended = m.state === "suspended", failed = null, done = null;
			const look = () => { suspended ||= m.state === "suspended"; }; m.addEventListener("state", look);
			const renew = bunix.session.keep("renew").then((v) => { done = v; say("renewed " + v); }, (e) => { failed = (e.code ?? "") + " " + e.message; say("refused " + failed); });
			while (!suspended && !failed && done === null && performance.now() - t0 < ${LIMIT}) await new Promise((go) => setTimeout(go, 10));
			if (suspended) {
				m.saveNow(900); await new Promise((go) => setTimeout(go, 1500)); m.goOn(); bunix.session.write("Q=late${i}\\n"); m.saveNow(900); m.goOn();
				await Promise.race([renew, new Promise((go) => setTimeout(go, ${LIMIT}))]);
				end = done !== null ? "a new worker" : failed ? "REFUSED after suspended" : "NO NEW WORKER in ${LIMIT / 1000} s";
			} else end = done !== null ? "returned " + done + " and never suspended (state " + m.state + ")" : failed ? "refused: " + failed : "NEITHER in ${LIMIT / 1000} s";
			for (const [n, f] of [["state", onState], ["log", onLog], ["state", look]]) m.removeEventListener(n, f);
			const l = await navigator.locks.query();
			return { end, first, state: m.state, ms: Math.round(performance.now() - t0), log, locks: "held " + l.held.map((k) => k.name).length + ", waiting " + l.pending.length };
		})()`) as Seen;
		// What a person would see: does Linux answer now?
		const t1 = Date.now(); await t.type(`echo alive${i}`); const alive = await t.waitText(new RegExp(`\\nalive${i}\\n`), 20_000).then(() => `answers after ${Date.now() - t1} ms`, () => (silent++, "NO ANSWER in 20 s"));
		const kind = r.end.replace(/ \d+ and/, " and"); sum[kind] = (sum[kind] ?? 0) + 1;
		console.log(`HANG ${V} round ${i}: stay ${answer} ms; ${r.end}; at first ${r.first}, then ${r.state}, ${r.ms} ms; Linux ${alive}; locks ${r.locks}${r.end === "a new worker" ? "" : `; ${r.log.join(" | ")}`}`);
	}
	console.log(`HANGS ${V}: ${Object.entries(sum).map(([k, n]) => `${n} x ${k}`).join("; ")}; Linux silent ${silent} times`);
} }, own: { async run(x) {
	// Without a wish of the test: how long after the answer that follows "Stay" does the page save by itself, and does it meet the refusal, which costs 15 s?
	const t = await x.first(), all: number[] = [];
	await t.waitRunning(); await t.waitText(PROMPT); await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
	for (let i = 0; i < Number(process.env.ROUNDS ?? 15); i++) {
		await t.type(`Z=${i}; echo stay${i}`); await t.waitText(new RegExp(`\\nstay${i}\\n`));
		x.b.stays = true; const before = x.b.asked;
		await t.p.evaluate("(() => { const m = bunix.session.machine, now = m.saveNow.bind(m); m.saveNow = (ms) => (now(0), m.saveNow = now, false); setTimeout(() => location.reload(), 0); })()");
		for (const end = Date.now() + 10_000; x.b.asked === before && Date.now() < end;) await sleep(20);
		if (x.b.asked === before) { console.log(`OWN ${V} round ${i}: the browser did not ask, not counted`); break; }
		const t0 = Date.now(); await t.type(`echo back${i} $Z`); await t.waitText(new RegExp(`\\nback${i} ${i}\\n`), 30_000); const answer = Date.now() - t0;
		x.b.stays = false; const t1 = Date.now(); let ms = -1;
		while (Date.now() - t1 < 60_000) { if (await t.p.evaluate("bunix.session.machine.state === 'parked'")) { ms = Date.now() - t1; break; } await sleep(50); }
		all.push(ms); const lines = (await t.report()).log.slice(-3).join(" | ");
		console.log(`OWN ${V} round ${i}: answer ${answer} ms, saved and at rest ${ms} ms after it; ${lines}`.slice(0, 600));
	}
	const s = [...all].sort((a, b) => a - b); console.log(`OWNS ${V}: ${s.length} rounds, at rest after ${s.join(" ")} ms; later than 10 s: ${s.filter((n) => n > 10_000 || n < 0).length}`);
} }, refuse: { async run(x) {
	// The order that the record of the hang shows, on purpose: the page asks for a save while the one of the question still runs. Then the user works on, and the browser is killed 10 s later.
	// In turns with the same without that wish. Is the wish refused, and are the programs lost?
	let t = await x.first(); const sum: Record<string, number[]> = {};
	await t.waitRunning(); await t.waitText(PROMPT); await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
	for (let i = 0; i < Number(process.env.ROUNDS ?? 10); i++) {
		const kind = i % 2 ? "no wish" : "a wish too early", v = 2000 + i;
		await t.waitFor("bunix.session.machine.state === 'parked'", 60_000);
		await t.type(`echo go${i}`); await t.waitText(new RegExp(`\\ngo${i}\\n`));
		const said = await t.p.evaluate(`(async () => { const m = bunix.session.machine; m.saveNow(0); m.goOn(); return ${i % 2 ? '"-"' : 'await bunix.session.keep("park").then((n) => "saved " + n, (e) => (e.code ?? "") + ": " + e.message)'}; })()`) as string;
		const t0 = Date.now(); await t.type(`P=${v}; echo ${v} >w${i}; sync; echo ok${i}`); await t.waitText(new RegExp(`\\nok${i}\\n`));
		let rest = -1; while (Date.now() - t0 < 10_000) { if (rest < 0 && await t.p.evaluate("bunix.session.machine.state === 'parked'")) rest = Date.now() - t0; await sleep(50); }
		x.b.kill("browser"); await x.b.gone(); await x.b.close().catch(() => {}); await x.browser();
		t = await x.tab(); const r = await t.mayStartAnew("each lost program is counted"); await t.waitText(PROMPT);
		await t.type(`echo it${i}-$P-$(cat w${i})-`); const there = new RegExp(`\\nit${i}-${v}-`).test(await t.waitText(new RegExp(`\\nit${i}-.*-\\n`))), file = (await t.text()).includes(`-${v}-`);
		(sum[kind] ??= [0, 0, 0])[0]!++; sum[kind]![1]! += Number(!there); sum[kind]![2]! += Number(file);
		console.log(`REFUSE ${V} round ${i}, ${kind}: ${said}; at rest after ${rest} ms; killed after 10 s: ${there ? "there" : "LOST"} (${r.how} ${r.why?.code ?? ""}), file ${file ? "safe" : "NOT SAFE"}`);
	}
	console.log(`REFUSED ${V}: ${Object.entries(sum).map(([k, [n, l, f]]) => `${k}: lost ${l} of ${n}, files safe ${f}`).join("; ")}`);
} }, later: { async run(x) {
	// After "Stay" the user works on: how long until all of it is saved and Linux rests? The browser is killed only then, so each round begins with a return. STAY=0: the same without the question, to see whose time it is.
	let t = await x.first(); const all: number[] = []; let lost = 0;
	await t.waitRunning(); await t.waitText(PROMPT); await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
	for (let i = 0; i < Number(process.env.ROUNDS ?? 10); i++) {
		const v = 3000 + i; await t.waitFor("bunix.session.machine.state === 'parked'", 60_000);
		await t.type(`echo go${i}`); await t.waitText(new RegExp(`\\ngo${i}\\n`));
		await t.p.evaluate(`(() => { const m = bunix.session.machine, t0 = performance.now(), say = (w) => (globalThis.seen ??= []).push(Math.round(performance.now() - t0) + " " + w); globalThis.seen = []; m.addEventListener("state", () => say(m.state)); m.addEventListener("log", (e) => say("log " + e.detail)); ${process.env.STAY === "0" ? "" : "m.saveNow(0); m.goOn();"} })()`);
		const t0 = Date.now(); await t.type(`P=${v}; echo ${v} >w${i}; sync; echo ok${i}`); await t.waitText(new RegExp(`\\nok${i}\\n`));
		let rest = -1; while (Date.now() - t0 < 45_000) { if (await t.p.evaluate("bunix.session.machine.state === 'parked'")) { rest = Date.now() - t0; break; } await sleep(25); }
		const seen = await t.p.evaluate("globalThis.seen") as string[], log = (await t.report()).log.slice(-4).join(" | "); all.push(rest < 0 ? 45_000 : rest);
		// COLD=1: the next round begins with a start from the disk, because something was written after the save. Then "LOST" means nothing here.
		if (process.env.COLD) { await t.type(`echo c >c${i}; sync; echo cc${i}`); await t.waitText(new RegExp(`\\ncc${i}\\n`)); }
		x.b.kill("browser"); await x.b.gone(); await x.b.close().catch(() => {}); await x.browser();
		t = await x.tab(); const r = await t.mayStartAnew("each lost program is counted"); await t.waitText(PROMPT);
		await t.type(`echo it${i}-$P-`); const there = new RegExp(`\\nit${i}-${v}-`).test(await t.waitText(new RegExp(`\\nit${i}-.*-\\n`))); lost += Number(!there);
		console.log(`LATER ${V} stay ${process.env.STAY ?? 1} round ${i}: at rest after ${rest} ms, then killed: ${there ? "there" : "LOST"} (${r.how} ${r.why?.code ?? ""}); ${seen.join(", ")}; ${log}`.slice(0, 900));
	}
	console.log(`LATERS ${V} stay ${process.env.STAY ?? 1}${process.env.COLD ? " cold" : ""}: ${[...all].sort((a, b) => a - b).join(" ")} ms; lost ${lost} of ${all.length}`);
} } });

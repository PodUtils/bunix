// SPDX-License-Identifier: 0BSD
// setup.ts tabs, its last step alone: Linux comes back, a command writes a file and flushes, and the tab is closed at once. What does the next tab find, and what did the page do at its end?
//   ROUNDS=10 LATE=0 node test/review/tabs-gap.ts close     LATE: ms between the return and the command
import { main } from "../case.ts";
import { PROMPT, sleep } from "../site.ts";
const V = process.env.VERSION ?? "?", LATE = Number(process.env.LATE ?? 0);
// The notes go to the storage of the browser, because the page is gone afterwards.
const NOTE = `(() => { const m = bunix.session.machine, k = "gap-notes", say = (w) => localStorage.setItem(k, (localStorage.getItem(k) ?? "") + Math.round(performance.now()) + " " + w + "; "); localStorage.removeItem(k); say("returned, " + m.state);
	m.addEventListener("state", () => say(m.state)); m.addEventListener("log", (e) => say("log " + e.detail));
	const now = m.saveNow.bind(m); m.saveNow = (ms) => { const a = performance.now(), was = m.state, ok = now(ms); say("saveNow(" + ms + ") in state " + was + ": " + (ok ? "saved" : m.written ? "written" : "NOT saved") + " after " + Math.round(performance.now() - a) + " ms"); return ok; };
	addEventListener("beforeunload", () => say("beforeunload")); addEventListener("pagehide", () => say("pagehide")); })()`;
await main({ close: { async run(x) {
	let t = await x.first(); await t.waitRunning(); await t.waitText(PROMPT); await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
	let cold = 0, files = 0, n = 0;
	await x.b.ctx.newPage();
	for (let i = 0; i < Number(process.env.ROUNDS ?? 10); i++) {
		await t.type(`P=${i}; echo set${i}`); await t.waitText(new RegExp(`\\nset${i}\\n`));
		await t.p.evaluate("bunix.session.sleep()"); await t.p.close();
		t = await x.tab(); const r0 = await t.waitRunning(); await t.p.evaluate(NOTE); await sleep(LATE);
		const t0 = Date.now(); await t.must(`echo mine${i} >/home/user/file; sync`); const cmd = Date.now() - t0;
		await t.p.close(); const closed = Date.now() - t0;
		t = await x.tab(); const r = await t.mayStartAnew("counted"), notes = await t.p.evaluate("localStorage.getItem('gap-notes')") as string, file = (await t.must("cat /home/user/file 2>/dev/null || true")).trim() === `mine${i}`;
		n++; cold += Number(r.how !== "resumed"); files += Number(file);
		console.log(`GAP ${V} late ${LATE} round ${i}: ${r.how} ${r.why?.code ?? ""}, file ${file ? "there" : "LOST"}; return ${r0.how} ${Math.round(r0.readyMs)} ms, command ${cmd} ms, closed after ${closed} ms; ${notes}`.slice(0, 900));
		await t.waitText(PROMPT);
	}
	console.log(`GAPS ${V} late ${LATE}: from the disk ${cold} of ${n}, files there ${files} of ${n}`);
} } });

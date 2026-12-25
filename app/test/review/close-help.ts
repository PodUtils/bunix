// SPDX-License-Identifier: 0BSD
// What helps somebody who closes the tab soon after a return? Nothing, a click into the terminal, or a key; and the close 2, 5, 10 or 15 s after the return.
//   ROUNDS=8 WAITS=2000,5000,10000,15000 node test/review/close-help.ts help
import { main } from "../case.ts";
import { PROMPT, sleep } from "../site.ts";
const V = process.env.VERSION ?? "?", WAITS = (process.env.WAITS ?? "2000,5000,10000,15000").split(",").map(Number), ACTS = (process.env.ACTS ?? "nothing,click,key").split(",");
await main({ help: { async run(x) {
	let t = await x.first(); await t.waitRunning(); await t.waitText(PROMPT); await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
	await x.b.ctx.newPage(); const sum: Record<string, { n: number; lost: number; asked: number }> = {}, rest: number[] = [];
	for (let i = 0; i < Number(process.env.ROUNDS ?? 8); i++) for (const wait of WAITS) for (const act of ACTS) {
		const v = `${i}x${wait}x${act}`; await t.type(`P=${v}; echo set-$P-`); await t.waitText(new RegExp(`\\nset-${v}-\\n`));
		await t.p.evaluate("bunix.session.sleep()"); await t.p.close();
		// No evaluate() on this page before the close: it would count as a click. The page notes itself when Linux has come back and when it rests.
		const page = await x.b.ctx.newPage(), hand = page as unknown as { mouse: { click(x: number, y: number): Promise<void> }; keyboard: { press(k: string): Promise<void> } }, said = Promise.withResolvers<number>(); let still = -1;
		page.on("console", (m: { text(): string }) => { const l = m.text(); if (l === "help back") said.resolve(Date.now()); if (l.startsWith("help still ")) still = Number(l.slice(11)); });
		await page.addInitScript(`(() => { let at = 0, was = false; const look = setInterval(() => { const m = globalThis.bunix?.session?.machine; if (!at && globalThis.bunix?.session?.state === "running" && m) { at = performance.now(); console.log("help back"); } if (at && !was && m?.state === "parked") { was = true; console.log("help still " + Math.round(performance.now() - at)); clearInterval(look); } }, 20); })()`);
		void page.goto(x.s.url).catch(() => {}); const t0 = await said.promise, before = x.b.asked;
		if (act !== "nothing") await hand.mouse.click(400, 300);
		if (act === "key") await hand.keyboard.press("Enter");
		await sleep(Math.max(0, t0 + wait - Date.now())); x.b.thinks = 0; await page.close({ runBeforeUnload: true });
		for (const late = Date.now() + 10_000; Date.now() < late && x.b.ctx.pages().includes(page);) await sleep(10);
		const asked = x.b.asked > before; t = await x.tab(); const r = await t.mayStartAnew("counted"); await t.waitText(PROMPT);
		const s = sum[`${act}, closed after ${wait / 1000} s`] ??= { n: 0, lost: 0, asked: 0 }; s.n++; s.lost += Number(r.how !== "resumed"); s.asked += Number(asked); if (act === "nothing" && still >= 0) rest.push(still);
	}
	for (const [k, s] of Object.entries(sum).sort()) console.log(`HELP ${V} ${k}: lost ${s.lost} of ${s.n}, the browser asked ${s.asked} times`);
	console.log(`HELP ${V}: untouched, Linux was saved and at rest after ${rest.sort((a, b) => a - b).join(" ")} ms`);
} } });

// SPDX-License-Identifier: 0BSD
// Linux starts from its disk, somebody opens a program, and some seconds later the page ends. The next visit has the program again.
// A program that is lost without a question of the browser is a fault.   node test/cold-close.ts [start] [setup]
//
//   start   after a start from the disk, in the page where Linux was turned off and in a new one, in turns
//   setup   after the first setup, each time in a new browser
//
//   ROUNDS  rounds of each end (start: 4, setup: 1)
//   BUSY=1  a program works without a pause all the time
//   ENDS    seconds after the prompt, and how: "5:tab 10:kill 20:kill". tab: closed as a person does it; kill: the browser is gone
import { rmSync } from "node:fs";
import { main, type Bench } from "./case.ts";
import { open, press } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

const ENDS = (process.env.ENDS ?? "5:tab 10:kill 20:kill").split(" ").map((e) => e.split(":") as [string, "tab" | "kill"]);

/** Open a program, wait, end the page, and look for the program in the next visit. */
async function end(x: Bench, t: Tab, [rest, way]: (typeof ENDS)[number], name: string, lost: string[]): Promise<Tab> {
	await t.waitText(PROMPT);
	await t.type(`P=${name}${process.env.BUSY ? "; (while :; do :; done) &" : ""}`);
	const t0 = Date.now();
	let still = 0;
	while (Date.now() - t0 < Number(rest) * 1000) {
		if (await t.p.evaluate("bunix.session.machine?.state === 'parked'")) still ||= Date.now() - t0;
		await sleep(50);
	}
	const log = (await t.report()).log.filter((l) => /saved \(/.test(l)).join(" | "), before = x.b.asked, seen = (await t.text()).slice(-400);
	if (way === "tab") {
		await x.b.ctx.newPage();
		await t.p.close({ runBeforeUnload: true });
		for (const late = Date.now() + 10_000; Date.now() < late && x.b.ctx.pages().includes(t.p);) await sleep(10);
	} else x.b.kill("browser");
	const asked = x.b.asked > before;
	if (way === "kill") await x.b.gone();
	await x.b.close();
	await x.browser();
	const next = await open(x, way === "kill" ? "kill" : ""), r = await next.mayStartAnew("each lost program is counted, and a loss without a question is the fault");
	await next.waitText(PROMPT);
	await next.type("echo it-$P-");
	const after = await next.waitText(/\nit-.*-\n/), there = new RegExp(`\\nit-${name}-\\n`).test(after), what = `${name}: ${way} ${rest} s after the prompt`;
	x.note(`${what}: ${there ? "there again" : `LOST (${r.how} ${r.why?.code ?? ""})`}${asked ? ", asked" : ""}; first still after ${still || "-"} ms; ${log}`);
	if (!there) x.note(`the terminal before the end: ${JSON.stringify(seen)}; and in the next visit: ${JSON.stringify(after.slice(-400))}`);
	if (!there && !asked) lost.push(what);
	return next;
}

await main({
	start: { async run(x) {
		let t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.waitFor("bunix.session.machine.stats?.offline", 180_000);
		const lost: string[] = [], rounds = Number(process.env.ROUNDS ?? 4);
		for (let i = 1; i <= rounds; i++) for (const e of ENDS) {
			await t.p.click("#m-off");
			await t.p.click("#ask-yes");
			await t.waitView("off", 60_000);
			if (i % 2) await t.p.click("#on");
			else {
				await x.b.close();
				await x.browser();
				t = await x.tab();
			}
			x.eq((await t.mayStartAnew("the user turned it off")).how, "booted", "a start from the disk");
			t = await end(x, t, e, `${i % 2 ? "same" : "new"}${i}`, lost);
		}
		x.eq(lost, [], "programs that were lost without a question");
	} },

	setup: { async run(x) {
		const lost: string[] = [], dir = x.dir;
		for (let i = 1; i <= Number(process.env.ROUNDS ?? 1); i++) for (const [n, e] of ENDS.entries()) {
			if (i > 1 || n) {
				await x.b.close();
				// Windows lets go of the files of an ended browser a moment later.
				rmSync(x.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
				(x as { dir: string }).dir = `${dir}-${i}-${n}`;
				await x.browser();
			}
			const t = await open(x);
			await press(x, t, ["welcome"]);
			await t.p.click("#setup button.main");
			await t.waitRunning();
			await end(x, t, e, `setup${i}`, lost);
		}
		x.eq(lost, [], "programs that were lost without a question");
	} },
});

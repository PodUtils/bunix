// SPDX-License-Identifier: 0BSD
// The page ends in the first moments after a return (e2e.ts soon).
import { KnownFault, type Bench } from "./case.ts";
import { PROMPT, sleep, visit } from "./site.ts";

const wait = async (fn: () => Promise<unknown>, what: string, ms = 30_000): Promise<void> => {
	for (const end = Date.now() + ms; !(await fn()); await sleep(100)) if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
};

/**
 * A fault that is known (R7): the browser is killed in the middle of the first save after a return. The save before does not fit the disk any
 * more, the new one is not whole, and the next visit starts from the disk. The cure is a save that both can use. Edge finds its processes too
 * late to be killed in that moment.
 */
export const SOON = process.platform === "linux" ? "R7, the browser killed in the middle of the first save after a return" : undefined;

/** Nobody has typed: no question can come, and the programs of the visits before stay. */
export async function soon(x: Bench): Promise<void> {
	let t = await x.first();
	await t.waitRunning();
	await t.waitText(PROMPT);
	// It writes to the disk by itself, as the log of a system does.
	await t.must("systemd-run -q --unit=beat sh -c 'while :; do date >>/home/user/beat; sync; sleep 0.3; done'");
	await t.type("P=stays; echo $P >~/p; echo set");
	await t.waitText(/\nset\n/);
	const lines = async () => Number(await t.must("wc -l </home/user/beat")), first = await lines();
	await wait(() => t.p.evaluate("bunix.session.sleep().then(() => bunix.session.state === 'asleep')"), "a save, and Linux sleeps");
	const how: string[] = [];
	const again = async (end: string, ms: number) => {
		if (end === "kill") {
			x.b.kill("browser");
			await x.b.gone();
			await x.browser({ restores: true });
		} else if (end === "tab") {
			await x.b.ctx.newPage();
			await t.p.close({ runBeforeUnload: true });
			await wait(async () => !x.b.ctx.pages().includes(t.p), "the end of the tab");
		}
		const before = x.b.asked;
		if (end === "reload") await t.p.reload();
		else t = end === "kill" ? await visit(x.b, x.s) : await x.tab();
		// Not waitForFunction(): in a tab that Edge opened by itself, the rule for scripts of the page counts for it too.
		for (const late = Date.now() + 60_000; !(await t.p.evaluate("globalThis.bunix?.session?.state === 'running'").catch(() => false)); await sleep(10)) x.ok(Date.now() < late, "Linux runs");
		const r = await t.report();
		how.push(`${end} ${ms}: ${r.how}${r.why?.code ? ` ${r.why.code}` : ""}${x.b.asked > before ? ", asked" : ""}`);
		await sleep(ms);
	};
	for (const end of ["reload", "tab", "kill"]) for (const ms of [0, 50, 200, 500, 1000, 1800]) await again(end, ms);
	x.note(`${how.length} ends in the first 2 s of a visit, with a question: ${how.filter((h) => h.endsWith("asked")).length}`);
	// "kill 0" ends the visit that lived for 1.8 s, and that is the moment of the known fault.
	const isKnown = (h: string) => !!SOON && h === "kill 0: booted snapshot-old";
	// The program works all the time, so the browser can ask. But the programs are there again after each end.
	x.eq(how.filter((h) => !isKnown(h) && !/: resumed(, asked)?$/.test(h)), [], "a page that ends soon after its return");
	// The first save does not begin at the same moment each time: look for the fault some times more.
	for (const ms of SOON ? [1500, 1650, 1800, 1950, 2100, 2250, 2400, 2550] : []) {
		if (how.some(isKnown)) break;
		await sleep(ms);
		await again("kill", 0);
	}
	const lost = how.some(isKnown);
	await t.waitText(PROMPT);
	await t.type("echo it $P");
	x.ok((await t.waitText(/\nit( stays)?\n/)).includes("\nit stays\n") !== lost, `the running shell is ${lost ? "gone" : "there"}`);
	// More than the running programs is never lost.
	x.eq(await t.must("cat /home/user/p"), "stays", "the file of the user");
	const n = await lines();
	x.ok(n >= first, `the lines that were on the disk: ${n}, before ${first}`);
	if (lost) throw new KnownFault(how.filter(isKnown).join("; "));
	// With a user the writes go on at once.
	await sleep(2000);
	x.ok(await lines() > n + 2, "the program writes again");
}

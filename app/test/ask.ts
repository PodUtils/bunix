// SPDX-License-Identifier: 0BSD
// "Leave site?" Nothing is lost in silence: the browser asks when something
// here is not saved, and it does not ask when all is. The tab really closes.
//
//   node test/ask.ts [counter] [paste] [saved]

import { main, type Bench } from "./case.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

async function wait(fn: () => Promise<unknown>, what: string, ms = 30_000): Promise<void> {
	for (const end = Date.now() + ms; !(await fn().catch(() => false)); await sleep(20)) if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
}
/** The user closes the tab. True: the browser asked. */
async function close(x: Bench, t: Tab, stays: boolean): Promise<boolean> {
	const before = x.b.asked;
	x.b.stays = stays;
	await t.p.close({ runBeforeUnload: true });
	await wait(async () => x.b.asked > before || !x.b.ctx.pages().includes(t.p), "the question or the end of the tab");
	if (!stays) await wait(async () => !x.b.ctx.pages().includes(t.p), "the end of the tab");
	return x.b.asked > before;
}
/** A browser asks only somebody who has done something on the page. This does nothing in Linux. */
const click = (t: Tab) => t.p.click("#bar .space");
const count = async (t: Tab) => Number(await t.must("cat /run/n"));
/** The page has a save that all of Linux is in, and goes on from it. */
async function back(t: Tab, x: Bench): Promise<void> {
	await t.p.evaluate("bunix.session.sleep()");
	await t.p.reload();
	x.eq((await t.waitRunning()).how, "resumed", "the return");
}

/** With this in the tab, the next worker gets its machine only after 4 s, as on a slow drive. */
const LATE = `(() => {
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (m, ...more) {
		if (m?.t === "boot" && sessionStorage.getItem("late")) return void setTimeout(() => post.call(this, m, ...more), 4000);
		return post.call(this, m, ...more);
	};
})()`;

await main({
	/** A program goes on by itself after the return, and its writes wait. The save from before is still good, and it is not all that is there. */
	counter: { async run(x) {
		let t = await x.first();
		await x.b.ctx.newPage();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("systemd-run -q --unit=count sh -c 'n=0; while :; do n=$((n+1)); echo $n >/run/n; echo $n >>/home/user/n; sync; sleep 0.1; done'");
		await sleep(1000);
		let asked = 0, older = 0;
		for (let i = 0; i < 6; i++) {
			await back(t, x);
			await click(t);
			await sleep(200 + 200 * i);
			await t.p.evaluate(`(() => {
				const m = bunix.session.machine, now = m.saveNow.bind(m);
				m.saveNow = (ms) => { const saved = now(ms); globalThis.said = [saved, m.written, bunix.session.typed]; return saved; };
			})()`);
			const did = await close(x, t, true);
			if (!did) {
				// All of it was saved in time. Then the next visit has it.
				t = await x.tab();
				x.eq((await t.waitRunning()).how, "resumed", "a close without a question");
				continue;
			}
			const [saved, written, typed] = await t.p.evaluate("said") as boolean[];
			x.eq([saved, written, typed], [false, false, false], "the browser asks only for what is not saved, also when nobody typed");
			asked++;
			// The user stays, and Linux goes on.
			await click(t);
			const n = await count(t);
			await wait(async () => await count(t) > n + 3, "the program goes on when the user stays", 10_000);
			older++;
		}
		x.note(`6 closes after a return: the browser asked ${asked} times, and Linux went on ${older} times`);
		x.ok(asked > 0, "at least one close came before a save");
	} },

	/** Somebody pastes a line before Linux can take it. It is in no save. */
	paste: { async run(x) {
		const t = await x.first(LATE);
		await x.b.ctx.newPage();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("P=old; echo set");
		await t.waitText(/\nset\n/);
		await t.p.evaluate("bunix.session.sleep()");
		await t.p.evaluate("sessionStorage.setItem('late', '1')");
		await t.p.reload();
		await t.waitFor("bunix.session?.machine?.state === 'starting'");
		await t.p.click("h1:visible");
		await t.p.evaluate(`(() => {
			const data = new DataTransfer();
			data.setData("text/plain", "P=new\\n");
			document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
		})()`);
		x.eq(await t.p.evaluate("bunixKeys.list.length"), 1, "the page has the line");
		x.eq(await close(x, t, true), true, "a line that waits is a reason to ask");
		// The user stays, and the shell gets the line.
		await t.waitRunning();
		await t.type("echo it $P");
		await t.waitText(/\nit new\n/);
	} },

	/** Quiet, saved, and the user has typed before: no question. */
	saved: { async run(x) {
		let t = await x.first();
		await x.b.ctx.newPage();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("P=kept; echo set");
		await t.waitText(/\nset\n/);
		await wait(() => t.p.evaluate("bunix.session.machine.state === 'parked'"), "the machine stands still");
		x.eq(await close(x, t, false), false, "nothing to ask for");
		t = await x.tab();
		x.eq((await t.waitRunning()).how, "resumed", "the next visit");
		await t.type("echo it $P");
		await t.waitText(/\nit kept\n/);
	} },
});

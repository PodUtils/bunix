// SPDX-License-Identifier: 0BSD
// "Leave site?" Nothing is lost in silence: the browser asks when something
// here is not saved, and it does not ask when all is. The tab really closes.
//
//   node test/ask.ts [counter] [idle] [paste] [saved]

import { readFileSync } from "node:fs";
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
const click = (t: Tab) => t.p.click("#s-disk");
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

/** Whether the first writes after a return wait. Only then can the worker keep the save of before; else each close makes a whole new one. */
const WAITS = /^export const RETURN_WAITS = true;/m.test(readFileSync(new URL("../../mem/src/serve-vm.ts", import.meta.url), "utf8"));

/** With `slow` set, the worker does not hear that the browser can ask. So it keeps the save of before, as a slow PC does. */
const SLOW = `(() => {
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (m, ...more) { return post.call(this, m?.t === "save-now" && globalThis.slow ? { ...m, asks: false } : m, ...more); };
})()`;

await main({
	/**
	 * A program goes on by itself after the return. A close without a question
	 * must have all of it. If the first writes wait, the worker keeps the save
	 * of before in every second round, as on a slow PC: then the browser asks.
	 */
	counter: { async run(x) {
		let t = await x.first(SLOW);
		await x.b.ctx.newPage();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("systemd-run -q --unit=count sh -c 'n=0; while :; do n=$((n+1)); echo $n >/run/n; echo count $n >/dev/hvc0; echo $n >>/home/user/n; sync; sleep 0.1; done'");
		await sleep(1000);
		const seen = async () => Number(((await t.text()).match(/count \d+/g) ?? ["count 0"]).at(-1)!.slice(6));
		let asked = 0, whole = 0;
		for (let i = 0; i < 8; i++) {
			await back(t, x);
			await click(t);
			await sleep(200 + 100 * i);
			await t.p.evaluate(`globalThis.slow = ${i % 2 > 0}`);
			const last = await seen();
			if (!await close(x, t, true)) {
				if (WAITS) x.eq(i % 2, 0, "a slow PC has only the save of before, so the browser asks");
				t = await x.tab(SLOW);
				x.eq((await t.waitRunning()).how, "resumed", "a close without a question");
				const n = await count(t);
				x.ok(n >= last, `nothing was lost in silence: ${last} before, ${n} after`);
				whole++;
				continue;
			}
			asked++;
			// The user stays, and Linux goes on.
			await click(t);
			const n = await count(t);
			await wait(async () => await count(t) > n + 3, "the program goes on when the user stays", 10_000);
		}
		x.note(`8 closes after a return: ${whole} with a whole save and no question, ${asked} with a question`);
		if (WAITS) x.ok(asked >= 4, "each close on a slow PC has its question");
	} },

	/** Nobody uses Linux after the return, and nothing runs. The user looks, clicks and closes. A quick PC has nothing to ask. */
	idle: { async run(x) {
		let t = await x.first();
		await x.b.ctx.newPage();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("P=kept; echo set");
		await t.waitText(/\nset\n/);
		const all: string[] = [];
		for (let i = 0; i < 8; i++) {
			await back(t, x);
			await click(t);
			await sleep(100 + 300 * i);
			const { ms } = await t.p.evaluate("bunix.session.machine.report") as { ms: number }, asked = await close(x, t, false);
			all.push(`${100 + 300 * i} ms${asked ? " asked" : ""}`);
			t = await x.tab();
			x.eq((await t.waitRunning()).how, "resumed", "the next visit");
			if (ms > 700) all.push(`(a slow start, ${Math.round(ms)} ms)`);
		}
		await t.type("echo it $P");
		await t.waitText(/\nit kept\n/);
		x.note(`closes after a return: ${all.join(", ")}`);
		x.ok(all.filter((l) => l.endsWith("asked")).length <= (all.some((l) => l.startsWith("(")) ? 8 : 1), "a quick PC asks nobody who has nothing to lose");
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

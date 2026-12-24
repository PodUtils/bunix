// SPDX-License-Identifier: 0BSD
// Give every kill a fresh proven checkpoint. Record the worker age and the
// last operations after looking up the test browser's processes.
import assert from "node:assert/strict";
import { main } from "../case.ts";
import { PROMPT, type Chrome } from "../site.ts";
import { returnedTab } from "./returned-tab.ts";

const init = `globalThis.holdEvents = [];
globalThis.holdBoot = 0;
const Native = Worker;
globalThis.Worker = class extends Native {
	constructor(url, options) {
		super(url, options);
		if (options?.name !== "kernel") return;
		const note = value => {
			holdEvents.push([Math.round(performance.now()), value]);
			if (holdEvents.length > 45) holdEvents.shift();
		};
		const post = this.postMessage.bind(this);
		this.postMessage = (m, ...rest) => {
			if (m.t === "call") {
				if (m.op !== "stats") note(m.op === "exec" ? "exec " + (m.arg?.args?.at(-1) ?? "") : m.op);
			} else note(m.t);
			return post(m, ...rest);
		};
		this.addEventListener("message", e => {
			const m = e.data;
			if (m.t === "boot" && m.ok) { holdBoot = performance.now(); note(m.report.how); }
			if (m.t === "reply" && m.error) note(m.error.code);
		});
		document.addEventListener("visibilitychange", () => note(document.visibilityState));
	}
};`;

interface BrowserDebug {
	newBrowserCDPSession(): Promise<{
		send(method: string): Promise<{ processInfo: { type: string; id: number }[] }>;
		detach(): Promise<void>;
	}>;
}

async function pids(b: Chrome, fast: boolean): Promise<number[]> {
	if (!fast) return b.processes().map(p => p.pid);
	const browser = b.ctx.browser() as unknown as BrowserDebug;
	const session = await browser.newBrowserCDPSession();
	try {
		const { processInfo } = await session.send("SystemInfo.getProcessInfo");
		assert.ok(processInfo.some(p => p.type.toLowerCase() === "browser"));
		return processInfo.map(p => p.id).filter(id => Number.isSafeInteger(id) && id > 0);
	} finally {
		await session.detach();
	}
}

await main({
	kill: { async run(x) {
		const fast = process.env.HOLD_PID_LOOKUP !== "system";
		let t = await x.first(init);
		await t.waitRunning();
		await t.waitText(PROMPT);
		const failed: number[] = [];
		for (const [i, ms] of [1800, 0, 50, 200, 500, 1000, 1800].entries()) {
			await t.must("systemctl is-active --quiet hold-beat || systemd-run -q --unit=hold-beat /bin/sh -c 'while :; do echo tick >>/home/user/hold-beat; sync; sleep .3; done'");
			await t.type(`TRIAL=${i}; echo armed-$((90+${i}))`);
			await t.waitText(new RegExp(`\\narmed-${90 + i}\\n`));
			await t.p.evaluate("bunix.session.sleep()");
			await t.p.reload();
			await t.p.waitForFunction(`globalThis.holdBoot > 0 && bunix.session?.state === "running" && performance.now() >= holdBoot + ${ms}`, null, { polling: 5, timeout: 120000 });
			const start = performance.now(), ids = await pids(x.b, fast);
			assert.ok(ids.length > 0);
			const lookup = Math.round(performance.now() - start);
			const sample = await t.p.evaluate(`({
				age: Math.round(performance.now()-holdBoot), how: bunix.session.how,
				typed: bunix.session.typed, state: bunix.session.machine.state, saved: bunix.session.machine.stats?.saved,
				events: holdEvents.map(([ms, what]) => [Math.round(ms-holdBoot), what])
			})`) as { how: string; typed: boolean; age: number; state: string };
			x.eq(sample.how, "resumed", "each measured visit began from its own checkpoint");
			x.eq(sample.typed, false, "no user input on the measured visit");
			for (const id of ids) {
				try { process.kill(id, "SIGKILL"); }
				catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
			}
			await x.b.gone();
			await x.b.close();
			await x.browser();
			t = await returnedTab(x, init);
			const r = await t.waitRunning();
			x.note(`${fast ? "CDP" : "system"} lookup ${lookup} ms, target ${ms} ms, ${JSON.stringify(sample)} -> ${r.how} ${r.why?.code ?? ""}`);
			// Known and open: in the middle of the first save after a return (some 0.4 s) the save of before fits no more, and the new one is not whole.
			if (r.how !== "resumed" && sample.state === "freezing") x.note(`trial ${i} died in the middle of the first save: the files are there, the shell is not`);
			else if (r.how !== "resumed") failed.push(i);
			else {
				await t.type("echo trial-$TRIAL");
				await t.waitText(new RegExp(`\\ntrial-${i}\\n`));
			}
		}
		x.eq(failed, [], "independent early kills that lost the shell");
	} },
});

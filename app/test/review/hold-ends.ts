// SPDX-License-Identifier: 0BSD
// Measure each delay on the visit that is about to end.
import { main } from "../case.ts";
import { PROMPT, type Chrome } from "../site.ts";

const watch = `(() => {
	const poll = setInterval(() => {
		const s = globalThis.bunix?.session;
		if (!s) return;
		clearInterval(poll);
		const ready = () => {
			if (s.state === "running") globalThis.holdRunning ??= performance.now();
		};
		s.addEventListener("state", ready);
		ready();
	}, 5);
})()`;

async function spare(browser: Chrome) {
	const page = await browser.ctx.newPage();
	await page.goto("data:text/plain,spare");
}

await main({
	ends: { async run(x) {
		await spare(x.b);
		let t = await x.first(watch);
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.must("systemd-run -q --unit=hold-beat /bin/sh -c 'while :; do echo tick >>/home/user/hold-beat; sync; sleep .3; done'");
		await t.type("OLD=kept; echo armed-$((6*7))");
		await t.waitText(/\narmed-42\n/);
		await t.p.evaluate("bunix.session.sleep()");
		// Start even the zero-delay case with a running, resumed machine.
		await t.p.reload();
		x.eq((await t.waitRunning()).how, "resumed", "start of the measured visits");
		for (const end of ["reload", "tab", "kill"]) for (const ms of [0, 50, 200, 500, 1000, 1800]) {
			await t.p.waitForFunction(`globalThis.holdRunning !== undefined && performance.now() >= holdRunning + ${ms}`, null, { polling: 5, timeout: 60000 });
			const actual = await t.p.evaluate<number, undefined>("Math.round(performance.now() - holdRunning)");
			const before = x.b.asked;
			if (end === "reload") await t.p.reload();
			if (end === "tab") {
				const closed = t.p.waitForEvent("close", { timeout: 15000 });
				await t.p.close({ runBeforeUnload: true });
				await closed;
				x.ok(!x.b.ctx.pages().includes(t.p), "tab closed");
				t = await x.tab(watch);
			}
			if (end === "kill") {
				x.b.kill("browser");
				await x.b.gone();
				await x.b.close();
				await x.browser();
				await spare(x.b);
				t = await x.tab(watch);
			}
			const r = await t.waitRunning();
			x.note(`${end} at ${actual} ms (target ${ms}): ${r.how} ${r.why?.code ?? ""}`);
			x.eq(r.how, "resumed", `${end} after ${actual} ms`);
			// The program works all the time, so the browser can ask when the save is not there in time. That is no loss.
			if (end !== "kill" && x.b.asked > before) x.note(`the browser asked at ${end} ${ms}`);
		}
		await t.type("echo shell-$OLD");
		await t.waitText(/\nshell-kept\n/);
	} },
});

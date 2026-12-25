// SPDX-License-Identifier: 0BSD
// Close an untouched tab after a return. Read the file and ask the original shell for its variable.
import { randomUUID } from "node:crypto";
import { main, type Bench } from "./case.ts";
import { PROMPT } from "./site.ts";

const observe = `(() => {
	const dispatch = EventTarget.prototype.dispatchEvent;
	EventTarget.prototype.dispatchEvent = function(event) {
		if (event.type === "state" && event.detail === "running" && this === globalThis.bunix?.session) {
			performance.mark("returned");
			EventTarget.prototype.dispatchEvent = dispatch;
		}
		return dispatch.call(this, event);
	};
	addEventListener("beforeunload", () => {
		console.log("return-close-ms " + Math.round(performance.measure("close", "returned").duration));
	}, { capture: true, once: true });
})()`;

async function closeAfter(x: Bench, seconds: number): Promise<void> {
	const spare = await x.b.ctx.newPage();
	await spare.goto("data:text/plain,spare");
	const tab = await x.first();
	await tab.waitRunning();
	await tab.waitText(PROMPT);
	const marker = randomUUID();
	await tab.type(`kept='${marker}'; printf '%s\\n' "$kept" > ~/return-marker && sync && echo armed-$((6*7))`);
	await tab.waitText(/\narmed-42\n/);
	await tab.p.evaluate("bunix.session.sleep()");
	await tab.p.addInitScript(observe);
	await tab.p.reload();
	x.eq((await tab.waitRunning()).how, "resumed", "the visit starts from saved memory");
	const target = seconds * 1000;
	await tab.waitFor(`performance.getEntriesByName('returned').some(m => performance.now() - m.startTime >= ${target})`);
	const asked = x.b.asked;
	await Promise.all([tab.p.waitForEvent("close", { timeout: 20_000 }), tab.p.close({ runBeforeUnload: true })]);
	const elapsed = Number(x.b.console.find(s => s.startsWith("log: return-close-ms "))?.split(" ").at(-1));
	const next = await x.tab();
	const result = await next.mayStartAnew("an early close can lose the shell");
	await next.waitText(PROMPT);
	const file = await next.must("cat /home/user/return-marker");
	await next.type('printf "shell=<%s>\\n" "$kept"');
	const answer = await next.waitText(/\nshell=<[^>\n]*>\n/);
	const kept = answer.includes(`\nshell=<${marker}>\n`);
	x.note(`build ${x.s.site.build}, close at ${elapsed} ms, ${result.how}, shell kept ${kept}, file kept ${file === marker}, questions ${x.b.asked - asked}`);
	x.ok(elapsed >= target && elapsed <= target + 250, `close within 250 ms of ${target} ms`);
	x.eq(file, marker, "the synced file after the close");
	if (seconds !== 2) x.eq([result.how, kept], ["resumed", true], "the shell after the recommended wait");
}

await main({
	early: { run: x => closeAfter(x, 2) },
	ten: { run: x => closeAfter(x, 10) },
	fifteen: { run: x => closeAfter(x, 15) },
});

// SPDX-License-Identifier: 0BSD
// A setup command can finish entirely in RAM. A close that reports success
// must keep its result, including when the command ran just after a return.
import { main, type Bench } from "../case.ts";
import { PROMPT } from "../site.ts";
import { returnedTab } from "./returned-tab.ts";
import { recordCloseResult } from "./close-result.ts";

async function check(x: Bench, mode: "stream" | "exec" | "after") {
	const init = "globalThis.bunixTest = { session: { times: { quietFirst: 60000, quietHidden: 60000 } } }";
	let t = await x.first(init + recordCloseResult);
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must("test ! -e /run/hold-command");
	x.note("preparing the checkpoint");
	await t.p.evaluate("Promise.race([bunix.session.sleep(), new Promise((_, reject) => setTimeout(() => reject(new Error('initial sleep did not finish')), 30000))])");
	await t.p.reload();
	const first = await t.waitRunning();
	x.eq(first.how, "resumed", "initial return");
	const forceCurrent = process.env.HOLD_COMMAND_USE === "1";
	const result = await t.p.evaluate(async ({ mode, forceCurrent }) => {
		const { machine: m } = (globalThis as unknown as { bunix: { session: { machine: {
			ask(op: string, arg: object): Promise<{ code: number }>;
			exec(arg: object): Promise<{ exitCode: number }>;
			saveNow(ms: number): boolean;
			readonly ending: boolean;
			use(): void;
		} } } }).bunix.session;
		const tracked = m as typeof m & { goOn(): void };
		const go = tracked.goOn.bind(tracked);
		let cancellations = 0;
		tracked.goOn = () => { cancellations++; go(); };
		if (forceCurrent) m.use();
		const first = mode === "after" ? m.saveNow(forceCurrent ? 4200 : 2000) : null;
		const cell = (globalThis as unknown as { reviewCloseResult?: Int32Array }).reviewCloseResult;
		const firstCode = cell ? Atomics.load(cell, 0) : null;
		const t0 = performance.now();
		const args = ["-c", "printf accepted >/run/hold-command && test \"$(cat /run/hold-command)\" = accepted"];
		const cmd = { file: "/bin/sh", args };
		const request = mode === "stream" ? m.ask("run", { ...cmd, id: 73, silence: 10000 }).then(r => r.code)
			: m.exec(cmd).then(r => r.exitCode);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error(`order still pending after 15 s, first ${first}, ending ${m.ending}, goOn calls ${cancellations}`)), 15000);
		});
		const exit = await Promise.race([request, late]).finally(() => { clearTimeout(timer); });
		const ranAt = performance.now(), ending = m.ending;
		const saved = m.saveNow(2000);
		return { first, firstCode, exit, ending, saved, runMs: Math.round(ranAt - t0), closeMs: Math.round(performance.now() - ranAt) };
	}, { mode, forceCurrent });
	x.note(JSON.stringify(result));
	if (mode === "after") x.eq(result.first, true, "the first close was confirmed");
	x.eq(result.exit, 0, "the command wrote and read its result");
	x.ok(result.saved, "this trial needs a successful close");
	x.b.kill("browser");
	await x.b.gone();
	await x.b.close();
	await x.browser();
	t = await returnedTab(x, init);
	const again = await t.waitRunning();
	x.eq(again.how, "resumed", "return after the successful close");
	x.eq(await t.must("cat /run/hold-command 2>/dev/null || echo missing"), "accepted", "the completed command");
}

await main({
	stream: { run: x => check(x, "stream") },
	exec: { run: x => check(x, "exec") },
	after: { run: x => check(x, "after") },
});

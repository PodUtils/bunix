// SPDX-License-Identifier: 0BSD
// Check both orders of console input and close. Then move the resumed
// machine to another tab before sending anything else to its guest.
import { main } from "../case.ts";
import { PROMPT } from "../site.ts";
import { recordCloseResult } from "./close-result.ts";

await main({
	input: { async run(x) {
		const init = "globalThis.bunixTest = { session: { times: { quietFirst: 60000, quietHidden: 60000 } } }";
		let t = await x.first(init + recordCloseResult);
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.type("before=old; after=old; echo base-$((3*7))");
		await t.waitText(/\nbase-21\n/);
		const sleepAndReturn = async () => {
			await t.p.evaluate("bunix.session.sleep()");
			await t.p.reload();
			x.eq((await t.waitRunning()).how, "resumed", "return from sleep");
		};
		await sleepAndReturn();
		for (const requireCurrent of [false, true]) {
		const results = await t.p.evaluate(`(() => {
			const s = bunix.session, m = s.machine;
			if (${requireCurrent}) m.use();
			const first = m.saveNow(3500), code = Atomics.load(reviewCloseResult, 0);
			s.write("after=kept; echo delivered-$((7*9))\\r");
			const repeat = m.saveNow(2000), written = m.written;
			m.goOn();
			return { first, code, repeat, written };
		})()`) as { first: boolean; code: number; repeat: boolean; written: boolean };
		x.note(`before queued input: confirmed ${results.first}, status ${results.code}`);
		x.ok(results.first || !requireCurrent && results.code === 4, "a confirmed close or a proved earlier checkpoint");
		x.eq([results.repeat, results.written], [false, false], "input queued during close");
		await t.waitText(/\ndelivered-63\n/);
		await sleepAndReturn();
		}
		const saved = await t.p.evaluate(`(() => {
			const s = bunix.session;
			s.write("before=kept; echo typed-$((7*8))\\r");
			return s.machine.saveNow(3500);
		})()`);
		x.ok(saved, "the trial needs a confirmed close after input");
		x.b.kill("browser");
		await x.b.gone();
		await x.b.close();
		await x.browser();
		t = await x.tab(init);
		x.eq((await t.waitRunning()).how, "resumed", "first return after input");
		const other = await x.tab(init);
		await other.waitView("other");
		const start = performance.now();
		await other.p.click("#take");
		x.eq((await other.waitRunning()).how, "resumed", "handover after return");
		x.note(`handover took ${Math.round(performance.now() - start)} ms`);
		await t.waitView("other");
		await other.type("echo both $before $after");
		await other.waitText(/\nboth kept kept\n/);
		x.note(await other.must("for p in sqlite3 python3 apt-mark dpkg-query; do command -v \"$p\" || true; done; if command -v python3 >/dev/null; then python3 -c 'import sqlite3; print(sqlite3.sqlite_version)' || true; fi"));
	} },
});

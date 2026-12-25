// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { Saver, type Saved } from "../../../app/src/saver.ts";
import type { MachineStats } from "../../src/machine.ts";
import type { Page } from "../browser.ts";

/** Watch a real TCP reader without sending guest commands between samples. */
export async function slowStream(page: Page, run: (command: string) => Promise<{ stdout: string; exitCode: number | null }>) {
	const started = await run("setsid bash -c 'exec 3<>/dev/tcp/10.9.9.9/79 || exit 1; cat <&3 > /run/slow-lines' </dev/null >/dev/null 2>&1 &");
	assert.equal(started.exitCode, 0);
	const lines = () => run("wc -l < /run/slow-lines");
	let first = 0;
	for (let i = 0; i < 20 && first < 2; i++) {
		await new Promise(r => setTimeout(r, 250));
		first = Number((await lines()).stdout);
	}
	assert.ok(first >= 2, "the slow TCP reader did not start");
	const frames: number[] = [], actions: string[] = [];
	const machine = {
		state: "running",
		refresh: async () => {
			const stats = await page.evaluate<MachineStats, void>("machine.refresh()");
			frames.push(stats.frames);
			return stats;
		},
		freeze: () => page.evaluate("machine.freeze()"),
		resume: () => page.evaluate("machine.resume()"),
		park: () => { actions.push("park"); return page.evaluate("machine.park()"); },
	};
	const saver = new Saver({ machine, state: "running", host: { now: Date.now, view: { hidden: false } },
		serial: (fn: () => Promise<unknown>) => fn(), log: (line: string) => actions.push(line),
	} as unknown as Saved, { keepEvery: 2000 });
	saver.started();
	for (let i = 0; i < 10; i++) {
		await new Promise(r => setTimeout(r, 550));
		await saver.watch();
	}
	const last = Number((await lines()).stdout);
	console.log(JSON.stringify({ frames, actions, first, last }));
	assert.ok(frames.at(-1)! > frames[0]! && last >= first + 5, "the reader did not advance");
	assert.ok(actions.some(line => line.startsWith("saved (keep)")), "no running checkpoint completed");
	assert.ok(!actions.includes("park"), "slow traffic requested park");
}

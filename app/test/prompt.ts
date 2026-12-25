// SPDX-License-Identifier: 0BSD
// Check the first command on a fresh disk and the next cursor query after a resize.
// COUNT=24 LEVEL=70 node app/test/prompt.ts. LEVEL is the renderer CPU percentage.
// With --late, hold boot reports until the shell can read them.
// Use LEVEL=100 with an external CPU quota for the whole browser.
// VERSION selects a built site directory. OUT is the default.
import assert from "node:assert/strict";
import { drop } from "../../mem/test/leftovers.ts";
import { Chrome, profile, Tab, TestSite } from "./site.ts";

const count = Number(process.env.COUNT ?? 24), level = Number(process.env.LEVEL ?? 70);
assert.ok(Number.isSafeInteger(count) && count > 0, "COUNT must be a positive integer");
assert.ok(level > 0 && level <= 100, "LEVEL must be a CPU percentage");
if (process.env.VERSION) process.env.OUT = process.env.VERSION;

async function visit(site: TestSite): Promise<void> {
	const dir = profile("prompt"), b = await Chrome.launch(dir);
	try {
		const p = await b.ctx.newPage(), t = new Tab(p, site);
		const cdp = await b.ctx.newCDPSession(p);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 100 / level });
		await p.goto(site.url);
		await t.waitView("setup");
		// A disk boot exercises the login even if the site has a golden machine.
		// Delay its cursor reports until the shell reads input. Keep all real keys.
		await p.evaluate("bunix.hooks.session = { cold: true }");
		const late = process.argv.includes("--late");
		if (late) await p.evaluate(`const input = bunix.typed.input.bind(bunix.typed);
			globalThis.heldReports = [];
			bunix.typed.input = data => /^\\x1b\\[\\d+;\\d+R$/.test(data) ? heldReports.push(data) : input(data);
			globalThis.releaseReports = () => {
				bunix.typed.input = input;
				for (const report of heldReports) input(report);
			};`);
		await p.evaluate("void bunix.first()");
		const r = await t.waitRunning();
		assert.equal(r.how, "booted");
		const before = await t.waitText(/user@[\w-]+:~\$/);
		assert.doesNotMatch(before, /;\d+R|^R+$/m);
		if (late) await p.evaluate("releaseReports()");
		await t.type("echo FIRST-$TERM");
		await t.waitText(/\nFIRST-xterm-256color\n/, 5000);
		if (late) assert.deepEqual(await p.evaluate("heldReports"), []);

		const size = await p.evaluate("bunix.screen.size") as { rows: number; cols: number };
		await p.setViewportSize({ width: 790, height: 550 });
		await t.waitFor(`bunix.screen.size.cols < ${size.cols}`);
		const fitted = await p.evaluate("bunix.screen.size") as typeof size;
		assert.equal(await t.must("stty size </dev/hvc0"), `${fitted.rows} ${fitted.cols}`);
		// Read the cursor report from the controlling terminal, as resize does.
		await t.type(String.raw`s=$(stty -g); stty -echo -icanon; printf '\033[999;999H\033[6n'; IFS= read -r -t 1 -d R a; stty "$s"; [[ $a == $'\e['${fitted.rows}';'${fitted.cols} ]] && printf '\r\nCURSOR-%s\n' OK`);
		await t.waitText(/(?:^|\n)\s*CURSOR-OK(?:\n|$)/, 5000);
	} finally {
		await b.close();
		drop(dir);
	}
}

const site = await new TestSite().start();
try {
	for (let n = 1; n <= count; n++) {
		await visit(site);
		console.log(`PASS first prompt ${n}/${count} at renderer CPU ${level}%`);
	}
} finally {
	await site.stop();
}

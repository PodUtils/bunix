// SPDX-License-Identifier: 0BSD
// VERSION=r9 LEVEL=70% COUNT=24 node app/test/prompt.ts
// The caller sets the CPU quota. --throttle sets the renderer rate from LEVEL instead.
// --late starts from disk and holds boot cursor reports until the shell reads input.
import assert from "node:assert/strict";
import { drop } from "../../mem/test/leftovers.ts";
import { Chrome, profile, sleep, Tab, TestSite } from "./site.ts";

const version = process.env.VERSION ?? "local", level = process.env.LEVEL ?? "all";
const count = Number(process.env.COUNT ?? 24), late = process.argv.includes("--late");
assert.ok(Number.isSafeInteger(count) && count > 0, "COUNT must be a positive integer");

/** Resize reaches the guest asynchronously. A second fit can occur during stty. */
async function checkTtySize(t: Tab): Promise<void> {
	const deadline = performance.now() + 30_000;
	let guest: string, screen = "", sameSizeReads = 0;
	do {
		const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
		guest = await t.must("stty size </dev/hvc0", undefined, remaining);
		const { rows, cols } = await t.p.evaluate("bunix.screen.size") as { rows: number; cols: number };
		const live = `${rows} ${cols}`;
		sameSizeReads = live === screen ? sameSizeReads + 1 : 1;
		screen = live;
		if (guest === screen) return;
		if (sameSizeReads === 3) break;
		await sleep(100);
	} while (performance.now() < deadline);
	assert.equal(guest, screen, "the guest TTY follows the terminal size");
}

async function visit(site: TestSite): Promise<void> {
	const dir = profile("prompt"), b = await Chrome.launch(dir);
	try {
		const p = await b.ctx.newPage(), t = new Tab(p, site);
		if (process.argv.includes("--throttle")) {
			const percent = Number(level.replace(/%$/, ""));
			assert.ok(percent > 0 && percent <= 100, "use LEVEL=1% to 100% with --throttle");
			await (await b.ctx.newCDPSession(p)).send("Emulation.setCPUThrottlingRate", { rate: 100 / percent });
		}
		await p.goto(site.url);
		await t.waitView("setup");
		if (late) await p.evaluate(`bunix.hooks.session = { cold: true };
			const input = bunix.typed.input.bind(bunix.typed);
			globalThis.heldReports = [];
			bunix.typed.input = data => /^\\x1b\\[\\d+;\\d+R$/.test(data) ? heldReports.push(data) : input(data);
			globalThis.releaseReports = () => {
				bunix.typed.input = input;
				for (const report of heldReports) input(report);
			};`);
		await p.evaluate("void bunix.first()");
		const r = await t.waitRunning();
		if (late) assert.equal(r.how, "booted");
		const prompt = /user@[\w-]+:~\$/;
		// A cold boot can take several minutes under a whole-browser CPU quota.
		await t.waitText(prompt, 240_000);
		if (late) await p.evaluate("releaseReports()");
		await sleep(2500);
		const text = await t.text();
		const at = text.search(prompt);
		assert.ok(at >= 0, "the first prompt stays on the screen");
		assert.doesNotMatch(text.slice(0, at), /;\d+R|^R+$/m, "a cursor report above the prompt");
		const first = text.slice(at).split("\n")[0]!.trimEnd();
		await t.type("echo FIRST-$TERM");
		await t.waitText(/\nFIRST-xterm-256color\n/, 8000);
		assert.match(first, /^user@[\w-]+:~\$$/, "input in the first command line");
		if (late) assert.deepEqual(await p.evaluate("heldReports"), []);

		const size = await p.evaluate("bunix.screen.size") as { rows: number; cols: number };
		await p.setViewportSize({ width: 790, height: 550 });
		await t.waitFor(`bunix.screen.size.cols < ${size.cols}`);
		await checkTtySize(t);
		// The layout can change again while the user types. Take the size when xterm sends the report.
		await p.evaluate(`globalThis.reportSize = null;
			bunix.screen.term.onData(d => {
				if (/^\\x1b\\[\\d+;\\d+R$/.test(d)) globalThis.reportSize = bunix.screen.size;
			});`);
		// Read from the controlling terminal, through the final R, as resize does.
		const query = String.raw`s=$(stty -g); stty -echo -icanon; printf '\033[999;999H\033[6n'; IFS= read -r -t 1 -d R a; rc=$?; stty "$s"`;
		await t.type(`${query}; printf '\\r\\nDSR %d %q END\\n' "$rc" "$a"`);
		// The guest limits the read. Give its shell time to print the result under load.
		const line = /^DSR (.*) END$/m;
		const result = (await t.waitText(line, 60_000)).match(line)![1];
		const live = await p.evaluate("globalThis.reportSize") as typeof size | null;
		assert.ok(live, "the terminal sent a cursor report");
		assert.equal(result, `0 $'\\E[${live.rows};${live.cols}'`);
	} finally {
		await b.close();
		drop(dir);
	}
}

const site = await new TestSite().start();
let passed = 0;
try {
	for (let n = 1; n <= count; n++) {
		try {
			await visit(site);
			passed++;
			console.log(`PROMPT ${version} ${level} visit ${n}/${count} passed`);
		} catch (e) {
			console.error(`PROMPT ${version} ${level} visit ${n} failed: ${(e as Error).message}`);
		}
	}
} finally {
	await site.stop();
}
console.log(`PROMPTS ${version} ${level}: ${passed}/${count} clean first visits with a working shell and cursor report`);
if (passed < count) process.exitCode = 1;

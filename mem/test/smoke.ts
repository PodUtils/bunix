// SPDX-License-Identifier: 0BSD
// Boot, freeze, compact and resume once in a real browser, with checks.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { Browser, PeakSampler, WORK } from "./browser.ts";
import { serve } from "./serve.ts";

const [out, img] = [process.env.OUT!, process.env.IMG!];
rmSync(`${WORK}/smoke`, { recursive: true, force: true });
const s = await serve(0, { "/": out, "/img/": img });
const b = await Browser.launch("smoke");
try {
	const page = b.ctx.pages()[0]!;
	page.on("console", (m: { text(): string }) => console.log("[page]", m.text()));
	page.on("pageerror", (e: Error) => console.log("[error]", e.message));
	await page.goto(`http://127.0.0.1:${s.port}/index.html?${process.argv[2] ?? ""}`);
	await page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 60000 });
	const ev = await page.evaluate("JSON.stringify([window.failed, window.events], null, 0)");
	console.log(String(ev).slice(0, 6000));
	assert.equal(await page.evaluate("window.failed"), undefined);
	const run = (c: string) => page.evaluate((c) => (window as never as { machine: { exec(s: string): Promise<{ stdout: string }> } }).machine.exec(c).then((r) => r.stdout), c);
	console.log(await run("uname -a; free -m; cat /proc/swaps; echo $((6*7))"));
	await run("echo hello >/root/keep; mkdir -p /run/x; echo ram >/run/x/f; (while :; do sleep 1; date +%s >>/run/x/ticks; done) >/dev/null 2>&1 &");
	console.log("before", b.mem());
	const pk = new PeakSampler(b);
	console.log(await page.evaluate("machine.compact().then(c => JSON.stringify(c))"));
	assert.equal(await page.evaluate("machine.report.how"), "resumed");
	console.log("peak", pk.stop(), "after", b.mem());
	console.log(await run("cat /root/keep /run/x/f; sleep 2; wc -l /run/x/ticks; tail -1 /run/x/ticks; date +%s; free -m"));
	console.log(await page.evaluate("machine.refresh().then(c => JSON.stringify(c))"));
	console.log([...s.hits]);
} catch (e) {
	console.log(e);
	console.log(await b.ctx.pages()[0]!.evaluate("JSON.stringify(window.events) + window.text.slice(-3000)").catch(String));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
}

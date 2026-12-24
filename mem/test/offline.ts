// SPDX-License-Identifier: 0BSD
// The image cache in a real browser: the background fetch completes the
// store, and the next visits boot and read everything with the image's server
// down. Then the browser is killed, and the store still works.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { Browser, WORK, type Page } from "./browser.ts";
import { serve } from "./serve.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
rmSync(`${WORK}/offline`, { recursive: true, force: true });
const s = await serve(0, { "/": process.env.OUT!, "/img/": process.env.IMG! });
let b = await Browser.launch("offline");
const url = (q: string) => `http://127.0.0.1:${s.port}/index.html?mem=256&${q}`;
const up = (page: Page) => page.waitForFunction("window.failed || (window.machine && window.machine.state === 'running')", null, { timeout: 60_000 });
const sum = (page: Page) => page.evaluate("machine.exec(\"cd / && find /usr -xdev -type f | grep -v -e kw -e /usr/local/ -e licenses/unkernel | LC_ALL=C sort | tr '\\\\n' '\\\\0' | xargs -0 cat | cksum\").then((r) => r.stdout.trim())");
const marker = randomUUID();
const image = () => [...s.hits].filter(([k]) => k.startsWith("/img/")).reduce((n, [, h]) => n + h.n, 0);
try {
	let page = b.ctx.pages()[0]!;
	await page.goto(url("background=1"));
	await up(page);
	assert.equal(await page.evaluate("window.failed"), undefined);
	const t0 = Date.now();
	for (;;) {
		const i = await page.evaluate("machine.refresh().then((s) => [s.image.chunks, s.image.total, s.image.ramBytes])") as number[];
		if (i[0] === i[1]) break;
		assert.ok(Date.now() - t0 < 60_000, `only ${i} chunks`);
		await sleep(250);
	}
	console.log(`the store is complete after ${Date.now() - t0} ms, ${image()} requests`);
	assert.ok(b.pids().length, "the test can see the running browser");
	b.kill("browser");
	await b.gone();
	assert.equal(b.pids().length, 0, "the killed browser exited");
	await b.ctx.close().catch(() => {});
	s.hits.clear();
	s.down.add("/img/");
	for (let visit = 0; visit < 2; visit++) {
		b = await Browser.launch("offline");
		page = b.ctx.pages()[0]!;
		await page.goto(url(""));
		await up(page);
		assert.equal(await page.evaluate("window.failed"), undefined);
		const actual = await sum(page);
		assert.equal(actual, process.env.USR_SUM);
		console.log(`visit ${visit}: cksum ${actual}`);
		const st = await page.evaluate<{ requests: number; netBytes: number }, void>("machine.refresh().then(s => s.image)");
		assert.equal(st.requests, 0, "the guest attempted a network read of the image");
		assert.equal(st.netBytes, 0);
		console.log(`visit ${visit}: ${await page.evaluate("machine.report.how")}, ${image()} image requests served`, st);
		assert.equal(image(), 0);
		// The second visit resumes from the file, still without the server.
		if (visit === 0) {
			assert.equal(await page.evaluate("machine.report.how"), "booted");
			assert.equal(await page.evaluate(`machine.exec('echo ${marker} >/run/offline-check').then(r => r.exitCode)`), 0);
			await page.evaluate("machine.suspend().then(() => 0)");
		} else {
			assert.equal(await page.evaluate("machine.report.how"), "resumed");
			assert.equal(await page.evaluate("machine.exec('cat /run/offline-check').then(r => r.stdout.trim())"), marker);
		}
		await b.close();
	}
	console.log("PASS boot, read and resume without the image's server");
} catch (e) {
	console.log(e);
	console.log(String(await b.ctx.pages()[0]!.evaluate("JSON.stringify(events).slice(-3000)").catch(String)));
	process.exitCode = 1;
} finally {
	await b.close();
	await s.close();
}

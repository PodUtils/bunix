// SPDX-License-Identifier: 0BSD
// Measure the published files, the installed cache and a direct visit to each guide.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { listen, siteServer } from "../../../app/serve.ts";

const [site, destination] = process.argv.slice(2);
if (!site) throw Error("Pass the packed site and an optional output JSON file.");
const out = resolve(site), descriptor = JSON.parse(await readFile(join(out, "site.json"), "utf8"));
const base = `p/${descriptor.build}/`;
const archive = JSON.parse(await readFile(join(out, base, "help-pages.json"), "utf8"));
const requests = new Map();
const server = siteServer(out, { onSent(path, bytes) { requests.set(path, (requests.get(path) ?? 0) + bytes); } });
const origin = `http://127.0.0.1:${await listen(server)}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
const report = { build: descriptor.build, browser: browser.version(), startup: {}, pages: [] };

try {
	const boot = await browser.newContext();
	const welcome = await boot.newPage();
	await welcome.goto(origin);
	await welcome.locator("#setup-own").waitFor({ timeout: 60000 });
	await welcome.waitForFunction(async base => {
		const reg = await navigator.serviceWorker.getRegistration();
		return !!reg?.active && !!(await caches.match(base + "help-pages.json"));
	}, base, { timeout: 60000 });
	const cacheBytes = await welcome.evaluate(async base => {
		const sizes = {};
		for (const key of await caches.keys()) {
			const cache = await caches.open(key);
			for (const request of await cache.keys()) {
				const path = new URL(request.url).pathname.slice(1);
				if (!path.startsWith(base)) continue;
				const name = path.slice(base.length);
				if (!/^(?:help[-.]|(?:firefox|desktop|relief|alpine)-|debian-prompt-|(?:debian|arch|ubuntu)-terminal-)/.test(name)) continue;
				const response = await cache.match(request);
				sizes[name] = (await response.arrayBuffer()).byteLength;
			}
		}
		return sizes;
	}, base);
	report.startup = {
		guideNavigations: [...requests.keys()].filter(path => path.startsWith("/help/")).length,
		cacheBodyBytes: cacheBytes,
		cacheTotal: Object.values(cacheBytes).reduce((n, bytes) => n + bytes, 0),
	};
	await boot.close();

	for (const [route, template] of Object.entries(archive.pages)) {
		const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1366, height: 850 }, colorScheme: "light" });
		const page = await context.newPage(), session = await context.newCDPSession(page);
		requests.clear();
		await page.goto(origin + "/" + route);
		const reading = await page.evaluate(async () => {
			await document.fonts.ready;
			await Promise.all([...document.images].map(img => img.decode()));
			const nav = performance.getEntriesByType("navigation")[0];
			return { title: document.querySelector("h1").textContent, loadMs: Math.round(nav.loadEventEnd) };
		});
		const { usedSize } = await session.send("Runtime.getHeapUsage");
		assert.equal(page.workers().length, 0, route);
		assert.ok(![...requests.keys()].some(path => path.endsWith("/app.js") || path.endsWith(".wasm")), route);
		report.pages.push({
			route, ...reading, htmlBytes: (await readFile(join(out, route, "index.html"))).byteLength,
			archiveEntryBytes: Buffer.byteLength(JSON.stringify(route) + ":" + JSON.stringify(template)),
			coldBodyBytes: [...requests.values()].reduce((n, bytes) => n + bytes, 0),
			pageHeapKiB: Math.round(usedSize / 1024),
		});
		await context.close();
	}
	const json = JSON.stringify(report, null, 2) + "\n";
	if (destination) await writeFile(destination, json, "utf8");
	else process.stdout.write(json);
	console.log(`${report.pages.length} pages measured, ${report.startup.cacheTotal} guide and picture bytes in the startup cache.`);
} finally { await browser.close(); await new Promise(done => server.close(done)); }

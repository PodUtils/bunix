// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import type { Browser } from "playwright-core";

export function sizes(dir: string): void {
	const html = readFileSync(join(dir, "index.html"), "utf8");
	const inline = /<style id="scene-poster">([\s\S]+?)<\/style>/.exec(html)?.[1];
	assert.ok(inline && inline.includes("data:image/webp;base64,"));
	const poster = Buffer.byteLength(inline);
	const code = brotliCompressSync(readFileSync(join(dir, "scene/stage.js"))).length;
	console.log(`Stage ${code} bytes compressed, inline poster and crop rules ${poster} bytes`);
	assert.ok(code <= 20_000);
	assert.ok(poster <= 45_000);
	const root = join(dir, "scene");
	for (const set of readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory())) {
		for (const theme of ["light", "dark"]) {
			const path = join(root, set.name, theme), files = readdirSync(path);
			const weight = (name: string) => statSync(join(path, name)).size;
			for (const scale of [1, 2]) {
				const both = (id: string) => weight(`${id}.${scale === 1 ? "r" : "r2"}.webp`) + weight(`${id}.${scale}.webp`);
				const parts = files.filter(f => f.endsWith(".r.webp") && !/^(core|wall)\./.test(f))
					.map(f => both(f.slice(0, -".r.webp".length))).sort((a, b) => b - a);
				const total = both("core") + (files.includes("wall.r.webp") ? both("wall") : 0) + parts.slice(0, 2).reduce((a, b) => a + b, 0);
				console.log(`${set.name} ${theme} ${scale}x, largest choice ${total} bytes`);
				assert.ok(total <= (scale === 1 ? 220_000 : 420_000));
			}
		}
	}
}

export async function firstPaint(browser: Browser, at: string): Promise<void> {
	for (const scale of [1, 2]) for (const theme of ["light", "dark"] as const) {
		const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, colorScheme: theme, deviceScaleFactor: scale });
		try {
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Network.enable");
			await cdp.send("Network.emulateNetworkConditions", {
				offline: false, latency: 150, downloadThroughput: 20_000_000 / 8, uploadThroughput: 20_000_000 / 8
			});
			await page.addInitScript(() => {
				const w = window as Window & { sceneColour?: number };
				const obs = new MutationObserver(() => {
					if (!document.querySelector(".rr-loaded [data-id=firefox] .rr-face")) return;
					obs.disconnect();
					requestAnimationFrame(() => requestAnimationFrame(() => { w.sceneColour = performance.now(); }));
				});
				obs.observe(document, { subtree: true, attributes: true, childList: true });
			});
			await page.goto(`${at}?view=system&features=desktop,browser`);
			// The browser writes the time of the first paint down a moment after it.
			await page.waitForFunction(() => "sceneColour" in window && performance.getEntriesByName("first-contentful-paint").length > 0);
			const times = await page.evaluate(() => ({
				first: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
				colour: (window as Window & { sceneColour?: number }).sceneColour,
				pictures: performance.getEntriesByType("resource").map(e => e.name).filter(n => n.includes("/scene/") && n.endsWith(".webp"))
			}));
			assert.ok(times.first && times.colour);
			const delay = Math.round(times.colour - times.first);
			console.log(`${theme} ${scale}x: first paint after ${Math.round(times.first)} ms, colour ${delay} ms later, 150 ms latency at 20 Mbit/s`);
			assert.ok(times.pictures.length >= 2);
			assert.ok(times.pictures.every(url => ["core", "wall"].some(n => url.endsWith(`/${theme}/${n}.${scale}.webp`)) || url.endsWith(`/${theme}/firefox.${scale}.webp`)));
			assert.ok(delay <= 900);
		} finally { await page.close(); }
	}
	const p = await browser.newPage({ viewport: { width: 360, height: 740 } });
	try {
		await p.route("**/scene/stage.js", r => r.abort());
		await p.goto(`${at}?view=system`);
		const ok = await p.evaluate(() => {
			const node = document.querySelector("#place")!, slot = node.getBoundingClientRect();
			const title = document.querySelector("#setup-title")!.getBoundingClientRect();
			return getComputedStyle(node).backgroundImage.includes("data:image/webp") && slot.top >= title.bottom
				&& slot.bottom < document.querySelector(".setup-page .lead")!.getBoundingClientRect().top;
		});
		assert.ok(ok, "the unmounted phone poster fits between heading and text");
	} finally { await p.close(); }
}

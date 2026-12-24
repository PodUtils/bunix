// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Browser } from "playwright-core";

export async function movement(browser: Browser, at: string): Promise<void> {
	const p = await browser.newPage({ viewport: { width: 1366, height: 768 } });
	try {
		await p.goto(`${at}?view=progress&p=.8&features=desktop,browser,office`);
		await p.waitForSelector('[data-id=writer] .rr-face[data-path$=".r.webp"]');
		await p.evaluate('import("./demo.js").then(m => m.scene.tell({done:["desktop","office"]}))');
		await p.waitForSelector('[data-id=writer] .rr-face + .rr-face');
		const ink = await p.evaluate(() => {
			const body = document.querySelector('[data-id=writer] .rr-body')!;
			const [before, after] = body.children;
			const motion = body.getAnimations({ subtree: true });
			for (const a of motion) a.pause();
			const times: number[] = [], positions = new Set<string>();
			let opaque = true;
			for (let ms = 0; ms < 800; ms += 5) {
				for (const a of motion) a.currentTime = ms;
				const opacity = Number(getComputedStyle(after!).opacity);
				if (opacity <= .001 || opacity >= .999) continue;
				times.push(ms);
				positions.add(getComputedStyle(body).transform);
				opaque &&= Number(getComputedStyle(before!).opacity) === 1;
			}
			return { ms: times.length * 5, positions: positions.size, opaque };
		});
		console.log(`Writer ink ${JSON.stringify(ink)}`);
		assert.ok(ink.ms >= 120 && ink.ms <= 160 && ink.positions === 1 && ink.opaque);
	} finally { await p.close(); }
}

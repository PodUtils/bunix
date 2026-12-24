// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";

const tell = (p: Page, facts: object) => p.evaluate(`import("./demo.js").then(m => m.scene.tell(${JSON.stringify(facts)}))`);
const view = (p: Page, name: string) => p.evaluate(`import("./demo.js").then(m => m.show(${JSON.stringify(name)}))`);
const wet = '[data-id=firefox] .rr-face[data-path$=".1.webp"]';
const dry = '[data-id=firefox] .rr-face[data-path$=".r.webp"]';

export async function exercise(browser: Browser, at: string): Promise<void> {
	const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, colorScheme: "light" });
	const p = await ctx.newPage();
	const errors: string[] = [];
	p.on("pageerror", e => errors.push(e.message));
	try {
		const bad = "**/firefox.1.webp";
		await p.route(bad, r => r.fulfill({ status: 404, body: "" }));
		await p.goto(`${at}?view=system&motion=0&features=desktop,browser`);
		await p.waitForSelector(dry);
		assert.equal(await p.locator(wet).count(), 0);
		assert.ok(await p.locator("#setup-next").isEnabled());
		await p.unroute(bad);
		await p.evaluate(() => dispatchEvent(new Event("online")));
		await p.waitForSelector(wet);
		console.log("Missing Firefox photograph kept its relief and recovered online");

		await tell(p, { page: "progress", life: "making", step: "features", done: [] });
		await p.waitForSelector(dry);
		await p.click("#demo-theme");
		await p.waitForSelector('[data-id=firefox] .rr-face[data-path*="/dark/"][data-path$=".r.webp"]');
		await tell(p, { done: ["browser"] });
		await p.waitForSelector(wet);
		assert.equal(await p.locator(".rr-desk").evaluate(d => d.getAnimations({ subtree: true }).length), 0);
		const other = await ctx.newPage();
		await other.goto(`${at}?view=system&motion=0&system=arch`);
		await other.waitForSelector('[data-set="arch-terminal"] .rr-face');
		assert.equal(await p.locator(".rr-stack").getAttribute("data-set"), "debian-desktop");
		await other.route("**/ubuntu-terminal/**", r => r.fulfill({ status: 404, body: "" }));
		await tell(other, { system: "ubuntu" });
		await other.waitForSelector(".rr-desk:not(.rr-loaded)");
		assert.equal(await other.locator("#sheet").getAttribute("data-preview"), "ubuntu-terminal");
		assert.equal(await other.locator(".rr-face").count(), 0);
		console.log("A system whose pictures do not come shows its own relief, and not the last system");
		await other.route(bad, r => r.fulfill({ status: 404, body: "" }));
		await other.goto(`${at}?view=ready&motion=0&features=desktop,browser`);
		await other.waitForSelector("[data-id=files] .rr-face");
		await other.waitForSelector(".rr-bed[data-id=firefox]", { state: "detached" });
		console.log("An installed program without its photograph is left out, and is no relief");
		await other.close();
		await p.bringToFront();

		const rest = await p.evaluate(async () => {
			const desk = document.querySelector(".rr-desk")!;
			let writes = 0, frames = 0;
			const observer = new MutationObserver(records => { writes += records.length; });
			observer.observe(desk, { attributes: true, subtree: true, childList: true });
			const original = window.requestAnimationFrame;
			window.requestAnimationFrame = fn => { frames++; return original.call(window, fn); };
			const count = () => performance.getEntriesByType("resource").filter(e => e.name.includes("/scene/")).length;
			const before = count();
			await new Promise<void>(r => setTimeout(r, 400));
			observer.disconnect();
			window.requestAnimationFrame = original;
			return { writes, frames, requests: count() - before, animations: desk.getAnimations({ subtree: true }).length };
		});
		assert.deepEqual(rest, { writes: 0, frames: 0, requests: 0, animations: 0 });
		console.log(`Reduced motion, theme change, independent tabs and idle for 400 ms: ${JSON.stringify(rest)}`);

		await p.evaluate(() => { delete document.documentElement.dataset.motion; });
		await tell(p, { done: [] });
		await p.waitForFunction(() => !!document.querySelector(".rr-desk")?.getAnimations({ subtree: true }).length);
		await p.setViewportSize({ width: 1024, height: 768 });
		await tell(p, { done: ["browser"] });
		await view(p, "machine");
		await p.waitForTimeout(900);
		assert.equal(await p.locator(".rr-desk").count(), 0);
		assert.equal(await p.locator("body").getAttribute("data-cover"), null);
		console.log("Resize, reversal and disposal during arrival released the scene");

		await p.goto(`${at}?view=ready&features=desktop,browser`);
		await p.waitForSelector(wet);
		await p.click("#setup-next");
		await p.waitForSelector("body[data-cover]");
		await view(p, "other");
		await p.waitForTimeout(1600);
		assert.equal(await p.locator("body").getAttribute("data-view"), "other", "a late launch must respect a tab taking over");
		assert.equal(await p.locator("body").getAttribute("data-cover"), null);
		assert.deepEqual(errors, []);
	} finally { await ctx.close(); }
}

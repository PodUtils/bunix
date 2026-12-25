// SPDX-License-Identifier: 0BSD
// Capture the published guides and real application views in disposable profiles.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { listen, siteServer } from "../../../app/serve.ts";

const [site, pictures] = process.argv.slice(2);
if (!site || !pictures) throw Error("Pass the packed site and a directory for the pictures.");
await mkdir(pictures, { recursive: true });
const server = siteServer(resolve(site));
const origin = `http://127.0.0.1:${await listen(server)}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
let count = 0;

async function capture(page, name) {
	for (const width of [1366, 390]) {
		await page.setViewportSize({ width, height: 850 });
		for (const colorScheme of ["light", "dark"]) {
			await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
			// A theme change can replace a picture's source in the next frame.
			await page.evaluate(async () => {
				await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
				await document.fonts.ready;
			});
			await page.waitForFunction(() => [...document.images].every(i => !i.checkVisibility() || (i.complete && i.naturalWidth > 0)));
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} at ${width}`);
			await page.screenshot({ path: join(pictures, `${name}-${width}-${colorScheme}.png`), fullPage: name === "computers" });
			count++;
		}
	}
}

try {
	const reader = await browser.newPage({ deviceScaleFactor: 1 });
	for (const [name, path] of [
		["help", ""], ["firefox", "first-steps/"], ["terminal", "text-only/"], ["saving", "saving/"],
		["missing-disk", "faults/disk-none/"], ["download", "faults/content-offline/"],
	]) {
		await reader.goto(origin + "/help/" + path);
		await capture(reader, name);
	}
	await reader.close();

	const context = await browser.newContext({ viewport: { width: 1366, height: 850 }, deviceScaleFactor: 1 });
	const machine = await context.newPage();
	await machine.goto(origin);
	await machine.locator("#setup-own").waitFor({ timeout: 60000 });
	await context.setOffline(false);
	await machine.locator("#help-top").click();
	await capture(machine, "setup-help");
	await machine.keyboard.press("Escape");
	await machine.locator("#setup-own").click();
	for (let i = 0; i < 6; i++) {
		const setup = machine.locator("#setup"), step = await setup.getAttribute("data-page");
		if (step === "summary") break;
		if (step === "use") await machine.locator("#use-terminal").check();
		if (step === "features") {
			for (const choice of await setup.locator('input[type="checkbox"]:checked').all()) await choice.uncheck();
		}
		if (step === "pc") await machine.locator("#pc-title").fill("Practice");
		await machine.locator("#setup-next").click();
		await machine.waitForFunction(previous => document.getElementById("setup").dataset.page !== previous, step);
	}
	assert.equal(await machine.locator("#setup").getAttribute("data-page"), "summary");
	await machine.locator("#setup-next").click();
	await machine.waitForFunction(() => document.getElementById("setup").dataset.page === "ready" ||
		document.body.dataset.view === "problem" || document.querySelector(".trouble:not([hidden]) button"), undefined, { timeout: 450000 });
	assert.equal(await machine.locator("#setup").getAttribute("data-page"), "ready", await machine.locator("body").innerText());
	await machine.locator("#setup-next").click();
	await machine.waitForFunction(() => document.body.dataset.view === "machine" && window.bunix.session?.state === "running", undefined, { timeout: 120000 });
	await machine.locator("#term").click();
	await machine.keyboard.type("pwd");
	await machine.keyboard.press("Enter");
	await machine.waitForFunction(() => {
		const b = window.bunix.screen.term.buffer.active;
		for (let i = 0; i < b.length; i++) if (b.getLine(i)?.translateToString(true).trim() === "/home/user") return true;
		return false;
	});
	await machine.keyboard.press("Alt+Shift+F1");
	await machine.locator("#page-help").waitFor();
	await capture(machine, "linux-help");
	await context.close();

	const home = await browser.newPage({ deviceScaleFactor: 1 });
	await home.goto(origin);
	await home.locator("#setup-own").waitFor({ timeout: 60000 });
	// Use the real library and home renderer. The names are sample records.
	await home.evaluate(async () => {
		const { machines, content, site } = window.bunix, release = await content.release(site.release);
		for (const [i, title] of ["Practice", "Writing desk", "Weekend project"].entries()) {
			const record = await machines.create({ system: release.system, release, title });
			await machines.save({ ...record, state: "ready", used: Date.now() - i * 86400000, features: [] });
		}
	});
	await home.goto(origin + "/?home");
	await home.locator("#home-title").waitFor();
	await capture(home, "computers");
	console.log(`${count} pictures of nine views at 1366 and 390 CSS pixels in light and dark.`);
} finally { await browser.close(); await new Promise(done => server.close(done)); }

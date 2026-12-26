// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve } from "../../../scripts/site-user.mjs";
import { Tab } from "../../../app/test/site.ts";
import { openFirefox } from "./open-firefox.mjs";

const site = process.argv[2] ?? process.env.OUT;
const small = process.argv[3] === "--report-4-gib";
const retry = process.argv[3] === "--retry-desktop";
if (process.argv.length > (small || retry ? 4 : 3)) throw Error("Pass SITE_DIR and optionally --report-4-gib or --retry-desktop.");
if (!site) throw Error("Pass a site with the recommended Firefox setup.");

// Refuse one desktop module load after the reader has saved a file.
async function checkDesktopRetry(tab, desktop) {
	const page = tab.p;
	await tab.must("echo saved > ~/desktop-check && sync", "user");
	await page.evaluate(() => {
		const content = window.bunix.content;
		const keep = content.keep;
		content.keep = function (part, ...args) {
			if (part.digest !== window.bunix.session.system.desktop.part) return keep.call(this, part, ...args);
			content.keep = keep;
			throw Error("Test interrupted the desktop download");
		};
	});
	await desktop.click();
	const message = page.locator('#notice[data-id="desktop"]');
	await message.waitFor();
	await page.locator("#help-machine").click();
	assert.equal(await page.locator("#page-help [data-guide]").getAttribute("href"), "help/faults/desktop-start/");
	const [guide] = await Promise.all([page.waitForEvent("popup"), message.getByRole("link").click()]);
	await guide.getByRole("heading", { name: "The desktop could not start" }).waitFor();
	assert.equal(await guide.locator("article h2").first().innerText(), "Is anything lost?");
	await guide.close();
	await page.keyboard.press("Escape");
	assert.equal(await tab.must("cat ~/desktop-check", "user"), "saved");
	await message.getByRole("button", { name: "Close", exact: true }).click();
	console.log("Returned to the terminal. Read the saved file. Opened the recovery guide.");
}

const { build } = JSON.parse(readFileSync(join(site, "site.json")));
const server = await serve(site);
let context, page;
try {
	// A private window can have less storage than the recommended installation needs.
	context = await chromium.launchPersistentContext("", {
		executablePath: process.env.CHROME, args: ["--no-sandbox"], viewport: { width: 1366, height: 768 },
	});
	page = context.pages()[0] ?? await context.newPage();
	if (small) await page.addInitScript(() => Object.defineProperty(navigator, "deviceMemory", { value: 4 }));
	console.log(`Build ${build}. Chromium ${context.browser().version()}. Memory report: ${small ? "4 GiB override" : "browser default"}.`);
	await page.goto(server.url + "help/");
	await page.getByRole("link", { name: "Open Firefox in your Linux", exact: true }).click();
	const instructions = await page.locator("article ol").first().innerText();
	for (const step of ["Open Linux", "Start desktop", "Got it", "double-click", "about:support"]) assert.ok(instructions.includes(step), step);
	if (small) {
		await page.getByRole("link", { name: "choose a desktop and Firefox during setup" }).click();
		assert.equal(await page.locator(":target").innerText(), "Choose Firefox during setup");
	}
	await page.getByRole("link", { name: "Open bunix", exact: true }).click();
	if (small) {
		await page.locator("#setup-offer").waitFor();
		assert.doesNotMatch(await page.locator("#setup-offer").innerText(), /web browser/i);
		await page.getByRole("button", { name: "Choose my own setup" }).click();
		if (await page.locator("#setup").getAttribute("data-page") === "system") {
			await page.getByRole("radio", { name: /Debian/ }).check();
			await page.getByRole("button", { name: "Next", exact: true }).click();
		}
		await page.locator("#use-desktop").check();
		const next = page.getByRole("button", { name: "Next", exact: true });
		await next.click();
		await page.getByRole("checkbox", { name: "Web browser", exact: true }).check();
		await next.click();
		await page.locator("#pc-title").waitFor();
		await next.click();
		assert.match(await page.locator("#setup").innerText(), /Web browser/);
		await page.getByRole("button", { name: "Install", exact: true }).click();
	} else {
		await page.getByRole("button", { name: "Install the recommended Linux", exact: true }).click();
	}
	const open = page.getByRole("button", { name: "Open Linux", exact: true });
	const problem = page.locator("#problem:visible, #setup-no:visible, #setup .trouble:visible button").first();
	await open.or(problem).first().waitFor({ timeout: 450000 });
	assert.ok(await open.isVisible(), "setup stopped before offering Open Linux");
	await page.locator("#help-top").click();
	assert.match(await page.locator("#page-help-text").innerText(), /Start desktop/);
	await page.keyboard.press("Escape");
	await open.click();
	const desktop = page.getByRole("button", { name: "Start desktop", exact: true });
	await desktop.waitFor({ timeout: 120000 });
	await page.locator("#help-machine").click();
	assert.match(await page.locator("#page-help-text").innerText(), /Start desktop/);
	assert.equal(await page.locator("#page-help [data-guide]").getAttribute("href"), "help/first-steps/");
	if (process.env.PICTURES) await page.screenshot({ path: join(process.env.PICTURES, "first-desktop-help.png") });
	await page.keyboard.press("Escape");
	const tab = new Tab(page, server);
	if (retry) await checkDesktopRetry(tab, desktop);
	const { shot, windowTitle } = await openFirefox(tab, desktop, { checkSupport: true, desktopIcon: retry });
	if (process.env.PICTURES) writeFileSync(join(process.env.PICTURES, "first-firefox.png"), shot);
	console.log("Help led from setup through the terminal and desktop to " + windowTitle + ".");
} catch (error) {
	if (page && !page.isClosed()) {
		const state = await page.locator("#setup:visible, #problem:visible").allInnerTexts().catch(() => []);
		if (state.length) console.error("The page at the stop:\n" + state.join("\n"));
		if (process.env.PICTURES) await page.screenshot({ path: join(process.env.PICTURES, "first-visit-stopped.png") }).catch(() => {});
	}
	throw error;
} finally {
	try { await context?.close(); } finally { server.stop(); }
}

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { App } from "../../../app/src/main.ts";
import { words } from "../../../app/src/words.ts";
import { offersDesktop, offersFirefox } from "../offer.ts";

export async function checkSetupGuides(welcome: Page): Promise<void> {
	const system = await welcome.evaluate(() => {
		const release = (window as unknown as { bunix: App }).bunix.newest!;
		return release.systems[release.system]!;
	});
	const choices = [{ use: "terminal", browser: false, guide: "text-only", label: "Terminal guide" }];
	if (offersDesktop(system)) choices.push({ use: "desktop", browser: false, guide: "programs", label: "Program guide" });
	if (offersFirefox(system)) choices.push({ use: "desktop", browser: true, guide: "first-steps", label: "Firefox guide" });
	const page = await welcome.context().newPage();
	try {
		for (const choice of choices) {
			await page.goto(welcome.url());
			await page.locator("#setup-own").click();
			const setup = page.locator("#setup");
			for (let i = 0; i < 6; i++) {
				const step = await setup.getAttribute("data-page");
				if (step === "summary") break;
				if (step === "features") {
					await page.locator("#help-top").click();
					await page.locator("#page-help").getByRole("heading", { name: words.panel.features[0], exact: true }).waitFor();
					await page.keyboard.press("Escape");
				}
				if (step === "use") await page.locator("#use-" + choice.use).check();
				if (step === "features" && choice.use === "desktop" && offersFirefox(system)) {
					await page.getByRole("checkbox", { name: "Web browser", exact: true }).setChecked(choice.browser);
				}
				await page.locator("#setup-next").click();
				await page.waitForFunction(old => document.getElementById("setup")!.dataset.page !== old, step);
			}
			assert.equal(await setup.getAttribute("data-page"), "summary");
			await page.locator("#help-top").click();
			const link = page.getByRole("link", { name: choice.label, exact: true });
			const [guide] = await Promise.all([page.waitForEvent("popup"), link.click()]);
			await guide.locator("article h1").waitFor();
			assert.equal(new URL(guide.url()).pathname, "/help/" + choice.guide + "/");
			await guide.close();
		}
	} finally {
		await page.close();
	}
}

// Keep Help open while a running Linux changes its programs.
export async function checkProgramHelp(page: Page): Promise<void> {
	await page.evaluate(() => { Object.defineProperty(navigator, "onLine", { configurable: true, value: true }); });
	const panel = page.locator("#page-help");
	for (const [step, topic] of [
		["features", words.panel.programs],
		["progress", words.panel.changingPrograms],
		["ready", words.panel.programsDone],
	] as const) {
		await page.evaluate(detail => dispatchEvent(new CustomEvent("test-programs", { detail })), step);
		if (step === "features") await page.keyboard.press("Alt+Shift+F1");
		await panel.getByRole("heading", { name: topic[0], exact: true }).waitFor();
		assert.equal(await panel.locator("#page-help-text").innerText(), topic[1]);
		assert.equal(await panel.locator("[data-guide]").getAttribute("href"), "help/programs/");
	}
}

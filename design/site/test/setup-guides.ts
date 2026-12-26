// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { App } from "../../../app/src/main.ts";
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

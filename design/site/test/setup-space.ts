// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Page } from "playwright-core";

// Make the browser refuse installation before setup can create a computer.
export async function checkSetupSpace(page: Page): Promise<void> {
	const session = await page.context().newCDPSession(page);
	const origin = new URL(page.url()).origin;
	await session.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 64 * 1024 ** 2 });
	try {
		const setup = page.locator("#setup");
		const help = page.locator("#page-help");
		for (const [step, guide] of [["welcome", "questions"], ["summary", "speed"]]) {
			if (step === "summary") {
				await page.locator("#setup-own").click();
				for (let i = 0; i < 6; i++) {
					const from = await setup.getAttribute("data-page");
					if (from === step) break;
					await page.locator("#setup-next").click();
					await page.waitForFunction(old => document.getElementById("setup")!.dataset.page !== old, from);
				}
			}
			assert.equal(await setup.getAttribute("data-page"), step);
			if (step === "welcome") await page.locator("#help-top").click();
			await page.locator("#setup-next").click();
			const refusal = page.locator("#setup-no");
			await refusal.or(page.locator("#problem:visible")).first().waitFor();
			assert.ok(await refusal.isVisible(), await page.locator("body").innerText());
			if (step === "summary") {
				const visible = await refusal.evaluate(message => {
					const { left, top, bottom, width } = message.getBoundingClientRect();
					const x = left + width / 2;
					return [top + 1, bottom - 1].every(y => message.contains(document.elementFromPoint(x, y)));
				});
				assert.ok(visible, "read the whole storage message above the buttons");
				await page.locator("#help-top").click();
			}
			await help.getByText(/This browser can give the site only/).waitFor();
			assert.equal(await help.locator("[data-guide]").getAttribute("href"), `help/${guide}/`);
			await page.keyboard.press("Escape");
		}
		const count = await page.evaluate(async () => {
			const { machines } = (window as unknown as { bunix: import("../../../app/src/main.ts").App }).bunix;
			return (await machines.list()).length;
		});
		assert.equal(count, 0, "setup refused both choices before creating a computer");
	} finally {
		await session.send("Storage.overrideQuotaForOrigin", { origin });
		await session.detach();
	}
}

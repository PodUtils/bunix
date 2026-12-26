// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { words } from "../../../app/src/words.ts";

export async function checkStartHelp(page: Page): Promise<void> {
	await page.evaluate(() => dispatchEvent(new Event("test-start")));
	await page.locator("#help-top").click();
	const panel = page.locator("#page-help");
	await panel.getByText(words.panel.steps[0], { exact: true }).waitFor();

	await page.evaluate(() => dispatchEvent(new CustomEvent("test-stall", { detail: true })));
	await panel.getByText(words.silent, { exact: true }).waitFor();
	const link = page.locator("#step-guide");
	assert.equal(await panel.locator("[data-guide]").getAttribute("href"), await link.getAttribute("href"));
	const [guide] = await Promise.all([page.waitForEvent("popup"), link.click()]);
	await guide.getByRole("heading", { name: "Is anything lost?" }).waitFor();
	assert.equal(new URL(guide.url()).pathname, "/help/faults/content-offline/");
	await guide.close();

	await page.locator("#step-again").click();
	await panel.getByText(words.panel.steps[0], { exact: true }).waitFor();
	assert.ok(await link.isHidden());
	assert.equal(await page.locator(":focus").getAttribute("id"), "steps-title");
	await page.keyboard.press("Escape");
	assert.ok(await panel.isHidden());
}

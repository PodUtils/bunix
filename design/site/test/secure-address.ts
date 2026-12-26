// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Browser } from "playwright-core";

// The test browser maps this HTTP name to the local site server.
// A loopback URL alone would give the page a secure context.
export async function checkSecureAddress(browser: Browser, port: string, mount: string): Promise<void> {
	const page = await browser.newPage();
	try {
		const address = new URL(`http://example.test:${port}${mount}/?new#setup`);
		await page.goto(address.href);
		assert.equal(await page.evaluate(() => window.isSecureContext), false);
		const fault = page.locator('[data-problem="secure"]');
		const recovery = fault.getByRole("link", { name: "Open bunix at its HTTPS address" });
		await recovery.waitFor();
		assert.ok(await recovery.evaluate(link => link === document.activeElement));
		address.protocol = "https:";
		assert.equal(await recovery.getAttribute("href"), address.href);
		assert.equal(await recovery.getAttribute("target"), "_blank");
		const [guide] = await Promise.all([
			page.waitForEvent("popup"),
			fault.getByRole("link", { name: /Help for secure/ }).click(),
		]);
		await guide.getByRole("heading", { name: "Is anything lost?" }).waitFor();
		assert.equal(new URL(guide.url()).pathname, mount + "/help/faults/secure/");
		await guide.close();
	} finally {
		await page.close();
	}
}

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { Refused } from "../../../app/src/no-relay.ts";

// Use the machine bar with reports from a test session.
export async function checkRelayDetail(page: Page): Promise<void> {
	const dialog = page.locator("#d-relay");
	const detail = dialog.locator("#relay-refused");
	const hostname = "a".repeat(63) + ".example";
	const original = page.viewportSize()!;
	try {
		await page.setViewportSize({ width: 360, height: 800 });
		for (const refused of [{ host: hostname, port: 443, count: 3 }, null]) {
			await page.evaluate(refused => {
				const app = (window as unknown as { bunix: { session: { net: { refused: Refused | null } } } }).bunix;
				app.session = { net: { refused } };
			}, refused);
			await page.locator("#s-net").click();
			await dialog.waitFor();
			if (refused) {
				assert.match(await detail.innerText(), /attempts without a relay: 3/);
				assert.ok((await detail.innerText()).includes(hostname + " on port 443"));
				assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
			} else {
				assert.ok(await detail.isHidden());
				assert.equal(await detail.textContent(), "");
			}
			await dialog.getByRole("button", { name: "Cancel" }).click();
		}
	} finally {
		await page.evaluate(() => { (window as unknown as { bunix: { session: null } }).bunix.session = null; });
		await page.setViewportSize(original);
	}
}

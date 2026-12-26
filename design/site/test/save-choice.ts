// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import type { Page } from "playwright-core";

// Change the reported download state between visits to the real Save dialog.
export async function checkSaveChoice(page: Page): Promise<void> {
	const save = page.getByRole("button", { name: "Save to a file", exact: true });
	const dialog = page.getByRole("dialog", { name: "Save your Linux to a file" });
	const whole = dialog.getByRole("radio", { name: /Include the whole system/ });
	try {
		for (const offline of [false, true]) {
			await page.evaluate(offline => {
				const app = (window as unknown as { bunix: import("../../../app/src/main.ts").App }).bunix;
				const release = app.newest!;
				Object.assign(app, { session: {
					release, system: release.systems[release.system], record: { system: release.system },
					machine: { stats: { offline, dataBytes: 4096 } },
				} });
			}, offline);
			await save.click();
			await dialog.waitFor();
			assert.equal(await whole.isEnabled(), offline);
			assert.equal(await whole.isChecked(), offline);
			const hint = dialog.locator("#save-wait");
			assert.equal(await hint.isVisible(), !offline);
			if (!offline) assert.match(await hint.innerText(), /Cancel.*Save to a file/s);
			await dialog.getByRole("button", { name: "Cancel" }).click();
		}
	} finally {
		await page.evaluate(() => { Object.assign((window as unknown as { bunix: object }).bunix, { session: null }); });
	}
}

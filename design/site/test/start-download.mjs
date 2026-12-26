// SPDX-License-Identifier: 0BSD
// Hold the first kernel download. Read help, retry, and send a command to Linux.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { readSite } from "../../../app/test/builds.ts";
import { main } from "../../../app/test/case.ts";
import { words } from "../../../app/src/words.ts";

await main({ download: { async run(x) {
	const { system } = readSite(x.s.dir);
	const kernel = "/c/" + system.kernel + "/unkernel.wasm";
	const first = x.s.options.first;
	let stalled = true;
	x.s.options.first = (req, res, path) => (stalled && path === kernel) || first?.(req, res, path);

	const tab = await x.first();
	await tab.waitView("steps");
	const page = tab.p;
	await page.locator("#help-top").click();
	const panel = page.locator("#page-help");
	await panel.getByRole("heading", { name: words.panel.steps[0] }).waitFor();
	const warning = page.locator("#step-silent");
	await warning.waitFor({ timeout: 60000 });
	const pictures = process.env.PICTURES;
	if (pictures) {
		await mkdir(pictures, { recursive: true });
		for (const [width, theme] of [[360, "dark"], [1366, "light"]]) {
			await page.setViewportSize({ width, height: 768 });
			await page.emulateMedia({ colorScheme: theme });
			await warning.scrollIntoViewIfNeeded();
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
			await page.screenshot({ path: join(pictures, "startup-" + width + "-" + theme + ".png") });
		}
	}
	const route = "help/faults/content-offline/";
	assert.equal(await panel.locator("[data-guide]").getAttribute("href"), route, "Help during a stalled download");
	const link = warning.getByRole("link", { name: words.noticeHelp });
	const [guide] = await Promise.all([page.waitForEvent("popup"), link.click()]);
	await guide.getByRole("heading", { name: "Is anything lost?" }).waitFor();
	assert.equal(new URL(guide.url()).pathname, "/" + route);
	await guide.close();
	stalled = false;
	await warning.getByRole("button", { name: words.tryAgain }).click();
	await tab.waitRunning();
	x.eq(await tab.must("echo 42"), "42", "Linux answered after retry");
	x.note("Read the download guide. Chose Try again. Linux answered 42.");
} } });

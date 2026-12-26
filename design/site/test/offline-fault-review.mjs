// SPDX-License-Identifier: 0BSD
// Check the Linux entry page and a saved guide in separate browser profiles.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright-core";
import { listen, siteServer } from "../../../app/serve.ts";

const baseline = process.argv[3] === "--before-guides";
const root = resolve(process.argv[2]);
const { build } = JSON.parse(await readFile(join(root, "site.json"), "utf8"));
const archive = "/p/" + build + "/help-pages.json";
let refuse = false, failures = 0, guideStatus = 0;
const server = siteServer(root, { first(req, res, path) {
	const status = refuse && path === archive ? 503 : path === "/help/saving/" && guideStatus;
	if (!status) return false;
	if (path === archive) failures++;
	res.writeHead(status, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
	res.end("Temporarily unavailable");
	return true;
} });
const origin = "http://127.0.0.1:" + await listen(server);
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
const results = [];
try {
	console.log("Build", build, "Chromium", browser.version());
	for (refuse of [false, true]) {
		const ctx = await browser.newContext();
		try {
			const page = await ctx.newPage();
			await page.goto(origin);
			await page.locator("#setup-next").waitFor({ timeout: 60000 });
			if (!refuse || baseline) {
				await page.waitForFunction(() => !!navigator.serviceWorker.controller);
				for (guideStatus of baseline ? [] : [503, 429]) {
					const guide = await ctx.newPage();
					const response = await guide.goto(origin + "/help/saving/");
					const ok = await guide.getByRole("heading", { name: "Save a copy and move to another PC" }).count() === 1;
					console.log("Saved guide. HTTP fault", guideStatus, "returned", response.status(), "guide visible", ok);
					results.push({ check: "saved guide on HTTP " + guideStatus, ok });
					await guide.close();
				}
				guideStatus = 0;
			} else {
				assert.ok(failures > 0, "the worker requested the guide archive");
				await page.waitForFunction(async () => !(await navigator.serviceWorker.getRegistration())?.installing);
			}
			await ctx.setOffline(true);
			const back = await ctx.newPage();
			let error = "";
			try { await back.goto(origin + "/?home&review=offline"); }
			catch (e) { error = e.message.split("\n")[0].replace(origin, "site"); }
			if (!error) await back.locator("#setup-next").waitFor({ timeout: 30000 });
			const visible = await back.locator("#setup-next").isVisible();
			console.log("Offline return. Archive fault", refuse, "welcome visible", visible, error);
			results.push({ check: "offline Linux page with archive fault " + refuse, ok: visible });
			if (baseline) assert.equal(failures, 0, "the old worker does not need the archive");
		} finally { await ctx.close(); }
	}
} finally {
	await browser.close();
	await new Promise(done => server.close(done));
}
for (const { check, ok } of results) console.log(ok ? "PASS" : "FAIL", check);
assert.ok(results.every(r => r.ok), "Recovery failed");

#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Open the test page in installed browsers with empty profiles, two times
// each, and print the results.
//
//   node scripts/host-test/run.mjs URL [chrome|msedge|/path/to/browser]...
//
// It needs playwright-core. Exit codes: 0 each result is "yes", 1 not, 64 usage.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, ...browsers] = process.argv.slice(2);
if (!url) {
	console.error("usage: run.mjs URL [chrome|msedge|PATH]...");
	process.exit(64);
}
const { chromium } = createRequire(join(process.cwd(), "x.js"))("playwright-core");
let bad = 0;
for (const b of browsers.length ? browsers : ["chrome"]) {
	const profile = mkdtempSync(join(tmpdir(), "host-test-"));
	for (const visit of ["first visit", "second visit"]) {
		const ctx = await chromium.launchPersistentContext(profile, { headless: true, ...(/[\\/]/.test(b) ? { executablePath: b } : { channel: b }) });
		try {
			const p = ctx.pages()[0] ?? await ctx.newPage();
			await p.goto(url);
			await p.waitForFunction("globalThis.hostTest", null, { timeout: 120_000 });
			for (const [name, r] of Object.entries(await p.evaluate("hostTest"))) {
				console.log(`${r.ok ? "yes" : "NO "} ${b} ${ctx.browser()?.version() ?? ""}, ${visit}: ${name}: ${r.text}`);
				if (!r.ok) bad++;
			}
		} catch (e) {
			console.log(`NO  ${b}, ${visit}: ${e.message}`);
			bad++;
		} finally {
			await ctx.close();
		}
	}
	rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(bad ? 1 : 0);

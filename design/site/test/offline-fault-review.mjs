// SPDX-License-Identifier: 0BSD
// Open the published site with a fresh browser profile for each fault.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { listen, siteServer } from "../../../app/serve.ts";

const out = resolve(process.argv[2] || process.env.OUT);
const guide = "/help/saving/";
const expected = readFileSync(resolve(out, "help/saving/index.html"), "utf8");
const { build } = JSON.parse(readFileSync(resolve(out, "site.json"), "utf8"));
const archive = "/p/" + build + "/help-pages.json";
console.log("Build", build);

async function waitForArchive(page) {
	const until = Date.now() + 15000;
	do {
		if (await page.evaluate(async path => Boolean(await caches.match(path)), archive)) return;
		await delay(100);
	} while (Date.now() < until);
	assert.fail("The browser did not save the guide archive.");
}

async function visit(archiveFault, guideStatus) {
	const requested = Promise.withResolvers();
	let offline = false;
	const server = siteServer(out, { first(req, res, path) {
		if (offline) { req.socket.destroy(); return true; }
		if (path === archive) {
			requested.resolve(true);
			if (archiveFault) {
				res.writeHead(archiveFault === "wrong bytes" ? 200 : 503, { "Content-Type": "application/json" });
				res.end("{}");
				return true;
			}
		}
		if (guideStatus && path === guide) {
			res.writeHead(guideStatus, { "Content-Type": "text/plain" });
			res.end("Try later.");
			return true;
		}
		return false;
	} });
	const origin = "http://127.0.0.1:" + await listen(server);
	const context = await chromium.launchPersistentContext("", { executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	try {
		const first = await context.newPage();
		await first.goto(origin + "/");
		await first.locator("#setup-own").waitFor({ timeout: 60000 });
		// A rejected install leaves no controller. Still try the actual offline visit.
		const controlled = await first.waitForFunction(() => !!navigator.serviceWorker.controller,
			undefined, { timeout: 10000 }).then(() => true, () => false);
		if (!archiveFault) {
			await waitForArchive(first);
		}
		assert.ok(await Promise.race([requested.promise, delay(10000, false, { ref: false })]),
			"The server received the archive request.");
		const next = await context.newPage();
		if (guideStatus) {
			const r = await next.goto(origin + guide);
			const wantCopy = !archiveFault;
			assert.equal(r.status(), wantCopy ? 200 : guideStatus);
			assert.equal(await r.text(), wantCopy ? expected : "Try later.");
			assert.ok(controlled && r.fromServiceWorker());
			if (archiveFault) {
				assert.equal(await first.evaluate(async url => !!await caches.match(url), archive), false);
				archiveFault = false;
				await first.goto(origin + "/?home&review=reconnected");
				await waitForArchive(first);
				const recovered = await first.goto(origin + guide);
				assert.ok(recovered.fromServiceWorker());
				assert.equal(recovered.status(), 200);
				assert.equal(await recovered.text(), expected);
				console.log("PASS later visit saved the verified archive");
			}
		} else {
			offline = true;
			await context.setOffline(true);
			const r = await next.goto(origin + "/?home&review=offline");
			await next.locator("#setup-own").waitFor();
			assert.ok(controlled && r.fromServiceWorker());
		}
	} finally {
		await context.close();
		await new Promise(done => server.close(done));
	}
}

for (const [fault, status] of [[false, 503], [false, 429], [false, 0], [true, 0], ["wrong bytes", 429]]) {
	const label = (status ? "guide HTTP " + status : "offline welcome") + ", archive fault " + fault;
	try { await visit(fault, status); console.log("PASS", label); }
	catch (error) { console.error("FAIL", label, error.message); process.exitCode = 1; }
}

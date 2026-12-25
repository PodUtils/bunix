// SPDX-License-Identifier: 0BSD
// Repeat the welcome check on a slower line. Evict the pieces before setup uses them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { firstMachine, prompt, serve, type, until } from "../../../scripts/site-user.mjs";
import { observeProbe } from "./probe-requests.mjs";

const source = process.argv[2];
if (!source) throw Error("Usage: node design/site/test/probe-eviction.mjs SITE_DIR");
const site = JSON.parse(readFileSync(join(source, "site.json"), "utf8"));
const release = JSON.parse(readFileSync(join(source, "c", site.release, "release.json"), "utf8"));
const digest = release.systems[release.system].image;
const paths = release.parts[digest].files.slice(0, 2).map(file => "/c/" + digest + "/" + file);

async function cached(page) {
	return page.evaluate(paths => Promise.all(paths.map(async path => {
		try {
			const r = await fetch(path, { cache: "only-if-cached", mode: "same-origin" });
			if (r.status === 504) return 0;
			if (!r.ok) throw Error("Unexpected cached status " + r.status);
			return (await r.arrayBuffer()).byteLength;
		} catch (error) {
			if (error instanceof TypeError) return 0;
			throw error;
		}
	})), paths);
}

async function estimate(page) {
	await until(page, '/Setup takes .+ on your connection/.test(document.querySelector("#setup-offer")?.textContent)', 45000);
	const offer = await page.locator("#setup-offer").innerText();
	return offer.match(/Setup takes (.+?) on your connection/)[1];
}

function minuteGroup(estimate) {
	if (estimate === "less than a minute") return 0;
	if (estimate === "about a minute") return 1;
	const minutes = /^about (\d+) minutes$/.exec(estimate);
	assert.ok(minutes, "expected an estimate in minutes for text setup: " + estimate);
	return Number(minutes[1]);
}

const server = await serve(source, 2500, 40);
let browser, observer;
try {
	observer = observeProbe(server.url, release);
	browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	const page = await browser.newPage();
	await page.addInitScript(() => Object.defineProperty(navigator, "deviceMemory", { value: 4 }));
	await page.goto(server.url);
	const fast = await estimate(page);
	const sizes = paths.map(() => release.parts[digest].piece);
	assert.deepEqual(await cached(page), sizes, "both welcome responses must be in the HTTP cache");
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Network.enable");
	const line = downloadThroughput => cdp.send("Network.emulateNetworkConditions", {
		offline: false, latency: 0, downloadThroughput, uploadThroughput: -1
	});
	await line(250000);
	// Open a new document without a browser reload that could itself bypass the cache.
	await page.goto("about:blank");
	await page.goto(server.url);
	const slow = await estimate(page);
	assert.ok(minuteGroup(slow) > minuteGroup(fast), "the slower line must show a longer estimate: " + [fast, slow]);
	assert.deepEqual(observer.result().counts.map(c => c.finished), [2, 2], "both welcome visits must measure the network");
	await line(-1);
	assert.deepEqual(await cached(page), sizes);
	await cdp.send("Network.clearBrowserCache");
	assert.deepEqual(await cached(page), [0, 0], "both pieces must be absent before installation");
	observer.click();
	await firstMachine(page);
	await prompt(page);
	await type(page, "uname -m; echo Refill$((6*7))OK", "/aarch64\\s+Refill42OK/");
	assert.deepEqual(await page.evaluate(() => window.bunix.record.recipe.features), []);
	const counts = observer.result().counts;
	const expected = { beforeClick: 2, afterClick: 1, finished: 3 };
	assert.deepEqual(counts, [expected, expected]);
	console.log(JSON.stringify({ build: site.build, browser: browser.version(), fast, slow, counts, answer: "Refill42OK" }));
} finally {
	observer?.close();
	try { await browser?.close(); } finally { server.stop(); }
}

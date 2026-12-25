// SPDX-License-Identifier: 0BSD
// Check that setup can replace a damaged HTTP cache entry for a measured piece.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { serve } from "../../../scripts/site-user.mjs";

const source = process.argv[2];
if (!source) throw Error("Usage: node design/site/test/probe-recovery.mjs SITE_DIR");
const site = JSON.parse(readFileSync(join(source, "site.json"), "utf8"));
const release = JSON.parse(readFileSync(join(source, "c", site.release, "release.json"), "utf8"));
const system = release.systems[release.system], image = { ...release.parts[system.image], digest: system.image };
assert.ok(image.chunks && image.files.length > 2, "use an image with checked chunks and multiple pieces");
const prefix = "c/" + image.digest + "/", first = prefix + image.files[0];
const worker = "p/" + site.build + "/load-worker.js", codec = "c/" + system.runtime + "/codec.wasm";
const dir = mkdtempSync(join(process.env.TEST_WORK ?? tmpdir(), "measured-piece-"));
let server, browser;

try {
	for (const path of [first, prefix + image.files.at(-1), worker, codec]) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		copyFileSync(join(source, path), join(dir, path));
	}
	writeFileSync(join(dir, "index.html"), "<!doctype html><title>Storage test</title>");
	const good = readFileSync(join(dir, first)), bad = Buffer.from(good);
	bad[bad.length - 1] ^= 1;
	writeFileSync(join(dir, first), bad);

	server = await serve(dir);
	browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	const page = await browser.newPage();
	await page.goto(server.url);
	const lastByte = cache => page.evaluate(async ({ first, cache }) => {
		const r = await fetch(first, { cache, mode: "same-origin" });
		if (r.status !== 200) throw Error("Expected a complete piece, got HTTP " + r.status);
		return new Uint8Array(await r.arrayBuffer()).at(-1);
	}, { first, cache });
	assert.equal(await lastByte("reload"), bad.at(-1));
	writeFileSync(join(dir, first), good);
	assert.equal(await lastByte("only-if-cached"), bad.at(-1), "the old body must still be cached");

	const message = await page.evaluate(async ({ image, worker, codec }) => {
		const bytes = await (await fetch(codec)).arrayBuffer();
		const loader = new Worker(worker, { type: "module" });
		let late;
		try {
			return await new Promise((resolve, reject) => {
				late = setTimeout(() => reject(Error("The verified image prefix did not finish")), 30000);
				loader.onerror = e => reject(Error(e.message));
				loader.onmessage = ({ data }) => { if (data.t !== "bytes") resolve(data); };
				loader.postMessage({ image, places: [location.href], codec: bytes, first: image.piece });
			});
		} finally {
			clearTimeout(late);
			loader.terminate();
		}
	}, { image, worker, codec });
	assert.deepEqual(message, { t: "done" });
	console.log(site.build, browser.version(), "The loader finished with a damaged piece in the HTTP cache.");
} finally {
	try { await browser?.close(); } finally {
		server?.stop();
		rmSync(dir, { recursive: true, force: true });
	}
}

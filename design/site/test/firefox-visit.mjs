// SPDX-License-Identifier: 0BSD
// Measure a fresh recommended installation. Follow the dock to a Firefox window.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { FIRST, firstMachine, prompt, serve, type, until } from "../../../scripts/site-user.mjs";
import { Tab } from "../../../app/test/site.ts";
import { openFirefox } from "./open-firefox.mjs";
import { deferBackground } from "./prefix.mjs";
import { observeReads, verifyDisks } from "./disk-reads.mjs";
import { observeBodies } from "./body-trace.mjs";

const [dir, ...options] = process.argv.slice(2);
const memoryOverride = options.includes("--report-8-gib");
const holdBase = options.includes("--hold-base-until-answer");
const traceReads = options.includes("--disk-reads");
if (!dir || options.some(o => !["--report-8-gib", "--hold-base-until-answer", "--disk-reads"].includes(o))) {
	throw Error("Pass SITE_DIR and optionally --report-8-gib, --hold-base-until-answer or --disk-reads with the test VM worker.");
}
const site = JSON.parse(readFileSync(join(dir, "site.json"), "utf8"));
const release = JSON.parse(readFileSync(join(dir, "c", site.release, "release.json"), "utf8"));
const system = release.systems[release.system];
for (const id of ["desktop", "browser"]) assert.ok(system.features?.[id]?.recommended, id + " must be recommended");
const server = await serve(dir, 2500, 40);
const bodies = observeBodies(server, release);
const capture = "firefox-" + site.build + (holdBase ? "-held" : "-ordinary") + ".png";
let browser, p;
try {
	browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	p = await browser.newPage({ viewport: { width: 1366, height: 768 } });
	if (memoryOverride) await p.addInitScript(() => Object.defineProperty(navigator, "deviceMemory", { value: 8 }));
	const diskReads = traceReads ? observeReads(p, release) : null;
	await p.goto(server.url);
	await until(p, FIRST, 120000);
	assert.equal(await p.locator("#setup").getAttribute("data-page"), "welcome");
	const pc = await p.evaluate(() => ({
		memoryGiB: navigator.deviceMemory ?? null,
		nativeMemoryGiB: Reflect.get(Navigator.prototype, "deviceMemory", navigator) ?? null,
		cpus: navigator.hardwareConcurrency,
	}));
	console.log(JSON.stringify({ build: site.build, browser: browser.version(), pc, memoryOverride, holdBase }));
	if (holdBase) await p.evaluate(deferBackground);
	const click = bodies.atMark(), before = click.total, start = performance.now();
	await firstMachine(p);
	await prompt(p);
	await type(p, "uname -m; echo First$((6*7))OK", "/aarch64\\s+First42OK/");
	function mark(event) {
		const msSinceClick = Math.round(performance.now() - start);
		const { roles, files, total } = bodies.atMark();
		const scene = Object.entries(files).filter(([path]) => path.includes("/scene/")).map(([path, bytes]) => ({
			file: path.split("/scene/")[1], byClick: click.files[path] ?? 0, bytes,
		}));
		return { event, msSinceClick, bytesSinceAddress: total, bytesSinceClick: total - before, roles, scene, ...(diskReads && { reads: diskReads() }) };
	}
	const answer = mark("answer");
	const fill = holdBase ? p.evaluate(() => window.bunix.session.machine.fetchRest()).then(() => null, error => error) : null;
	const features = await p.evaluate(() => window.bunix.record.features);
	if (diskReads) {
		const disks = await p.evaluate(() => {
			const { image, layers = [] } = window.bunix.session.system;
			return [image, ...layers];
		});
		verifyDisks(disks, answer.reads);
	}
	console.log(JSON.stringify(answer));
	for (const id of ["desktop", "browser"]) assert.ok(features?.includes(id), "installed machine needs " + id);
	const tab = new Tab(p, server);
	const { shot, windowTitle } = await openFirefox(tab, p.locator("#m-desktop"));
	console.log(JSON.stringify(mark("firefox")));
	console.log(JSON.stringify({ features, windowTitle }));
	if (process.env.PICTURES) writeFileSync(join(process.env.PICTURES, capture), shot);
	if (holdBase) {
		const error = await fill;
		if (error) throw error;
		await until(p, "window.bunix.session.machine.stats.offline", 300000);
		await p.context().setOffline(true);
		assert.match(await tab.must("tar --version", "user"), /GNU tar/);
		console.log("The base image finished downloading. Linux ran tar offline.");
	}
} catch (error) {
	if (p && process.env.PICTURES) {
		await p.screenshot({ path: join(process.env.PICTURES, "failed-" + capture), timeout: 5000 }).catch(() => {});
	}
	throw error;
} finally {
	bodies.close();
	try { await browser?.close(); } finally { server.stop(); }
}

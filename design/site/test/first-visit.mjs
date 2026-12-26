// SPDX-License-Identifier: 0BSD
// Use two complete static sites. Each visit starts a new browser and a new line.
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { FIRST, TEXT, prompt, serve, sleep, type, until } from "../../../scripts/site-user.mjs";
import { delayMaintenance, maskMaintenance, maintenanceLog, units, verifyLater } from "./maintenance.mjs";
import { answerMedians, checkPairs, pairBatch } from "./check-pairs.mjs";
import { sceneRequests } from "./scene-requests.ts";
import { observeProbe } from "./probe-requests.mjs";
import { backupPages } from "./backup-pages.mjs";
import { observeBodies } from "./body-trace.mjs";
import { bootResult, watchSetupBoot } from "./boot-route.mjs";
import { deferBackground, prefixResult, takeLastSample, traceGuestReads, watchPrefix } from "./prefix.mjs";

const [choice, oldDir, newDir, mode = "pairs", option, batchSpec, ...extra] = process.argv.slice(2);
if (!["text", "recommended"].includes(choice) || !oldDir || !newDir || !["pairs", "later-pairs", "trace", "scene-trace", "boot-trace", "boot-pairs", "probe-trace", "prefix-trace", "fill-trace", "fill-pairs", "maintenance-trace", "backup-pages", "body-trace", "sample"].includes(mode)) {
	throw Error("Usage: node design/site/test/first-visit.mjs text|recommended OLD_DIR NEW_DIR [pairs|later-pairs|trace|scene-trace|boot-trace|boot-pairs|probe-trace|prefix-trace|fill-trace|fill-pairs|maintenance-trace|backup-pages|body-trace|sample] [scene|text|firefox or maintenance trial]");
}
const goal = mode === "pairs" ? option : undefined;
if (goal && !(choice === "recommended" ? goal === "firefox" : ["scene", "text"].includes(goal))) {
	throw Error("Use text pairs with scene or text. Use recommended pairs with firefox.");
}
if (extra.length || (batchSpec && !goal)) throw Error("Use RUN/FIRST-LAST after the goal of a paired check.");
const batch = batchSpec ? pairBatch(batchSpec) : null;
const service = mode === "pairs" ? undefined : option;
const dirs = [oldDir, newDir].map(dir => resolve(dir));
const sceneTrace = mode === "scene-trace", sameMaintenance = mode === "maintenance-trace" || mode === "backup-pages";
const laterPairs = mode === "later-pairs", maintenance = sameMaintenance || laterPairs;
const later = laterPairs || service === "later";
const waitAtPrompt = service === "wait-at-prompt";
if (service && (!sameMaintenance || ![...units, "later", "wait-at-prompt"].includes(service))) throw Error("Unknown maintenance trial.");
const bodyTrace = mode === "body-trace";
const probeTrace = mode === "probe-trace";
const bootTrace = mode === "boot-trace" || mode === "boot-pairs";
if (bootTrace) assert.equal(choice, "text", "the boot comparison needs text only");
const fillTrace = mode === "fill-trace";
const fillPairs = mode === "fill-pairs";
const prefixTrace = mode === "prefix-trace" || fillTrace;
if (mode === "backup-pages" && service) throw Error("The page sample changes only the daily backup");
const trialUnits = mode === "backup-pages" ? ["dpkg-db-backup.service"] : later || waitAtPrompt ? [] : service ? [service] : units;
if (fillTrace || fillPairs) assert.equal(choice, "text", "the background comparison needs text setup");
if (maintenance) assert.equal(choice, "text", "the maintenance comparison needs text setup");
if (bootTrace || sceneTrace || sameMaintenance || prefixTrace || fillPairs) assert.equal(realpathSync(dirs[0]), realpathSync(dirs[1]), mode + " needs the same published directory twice");
const sites = dirs.map(dir => JSON.parse(readFileSync(join(dir, "site.json"), "utf8")));
const builds = sites.map(site => site.build);
const releases = bootTrace || probeTrace || bodyTrace || sceneTrace ? dirs.map((dir, i) =>
	JSON.parse(readFileSync(join(dir, "c", sites[i].release, "release.json"), "utf8"))) : [];
if (probeTrace) {
	assert.equal(choice, "text", "use the default system with text setup");
	const [a, b] = releases.map(r => r.systems[r.system]);
	assert.deepEqual([a.image, a.kernel, a.runtime, a.packs], [b.image, b.kernel, b.runtime, b.packs], "use the same guest inputs");
	assert.equal(releases[0].parts[a.image].piece, releases[1].parts[b.image].piece, "use the same base piece size");
}
const results = [[], []];
const sample = mode === "sample", tenPairs = mode === "pairs" || mode === "boot-pairs" || laterPairs || fillPairs;
const timed = tenPairs || sample || sceneTrace;
const sceneVisits = [];
const pairs = sample ? 1 : tenPairs ? 10 : 2;
const header = { ...(batch ? { batch } : {}), builds, choice, mode, profile: "fresh-normal", ...(goal ? { goal } : {}), ...(maintenance ? { trialUnits, later, ...(waitAtPrompt ? { trialPromptWaitMs: 3000 } : {}) } : {}), pairs, order: sample ? "AB" : "AB then BA, repeated", mbit: 20, rttMs: 40 };
console.log(JSON.stringify(header));
const records = [header];

async function startChoice(page) {
	if (await page.locator("#start").isVisible()) return "#start";
	const next = "#setup button.main";
	if (choice === "recommended") return next;
	if (await page.locator("#setup-text").isVisible()) return "#setup-text";
	await page.click("#setup-own");
	const step = page.locator("#setup");
	for (let i = 0; i < 8; i++) {
		const name = await step.getAttribute("data-page");
		if (name === "summary") return next;
		if (name === "use") await page.locator("#use-terminal").check();
		await page.click(next);
		await page.waitForFunction(old => document.querySelector("#setup").dataset.page !== old, name);
	}
	throw Error("The text setup did not reach its summary.");
}

// Stop the dynamic scene before the app opens its first view. Keep the published files and the inline poster.
function skipScene() {
	Object.defineProperty(window, "bunix", {
		configurable: true,
		set(app) {
			if (typeof app.look?.view !== "function") throw Error("The site has no scene view");
			app.look.view = () => { window.skippedSceneViews++; };
			window.skippedSceneViews = 0;
			Object.defineProperty(window, "bunix", { value: app, configurable: true, writable: true });
		}
	});
}

async function visit(dir, index) {
	const skip = sceneTrace && index === 1, trial = maintenance && index === 1;
	const server = await serve(dir, 2500, 40);
	let context, probe, bodies;
	try {
		if (bodyTrace || sceneTrace) bodies = observeBodies(server, releases[index]);
		if (probeTrace) probe = observeProbe(server.url, releases[index]);
		context = await chromium.launchPersistentContext("", {
			executablePath: process.env.CHROME, args: ["--no-sandbox"],
			viewport: { width: 1366, height: 768 }, colorScheme: "light",
		});
		const page = context.pages()[0] ?? await context.newPage();
		if (skip) await page.addInitScript(skipScene);
		if (prefixTrace) await page.addInitScript(watchPrefix, !fillTrace && index === 1);
		const requests = [], siteOrigin = new URL(server.url).origin;
		let phase = "address";
		const trace = request => {
			const { protocol, origin, pathname } = new URL(request.url());
			if (protocol === "http:" && origin === siteOrigin && (maintenance || sample || pathname.includes("/scene/") || /\d+k-\d+$/.test(pathname))) {
				requests.push([phase, pathname]);
			}
		};
		if (!tenPairs || bootTrace) page.context().on("request", trace);
		await page.goto(server.url);
		await until(page, `(${FIRST}) || document.body.dataset.view === "problem"`, 120000);
		if (await page.locator("#problem").isVisible()) throw Error(await page.locator("#problem").innerText());
		await sleep(500);
		const button = await startChoice(page);
		const front = button === "#start";
		if (bootTrace) {
			if (front && index === 1) await page.evaluate(() => { window.bunix.hooks.session = { ...window.bunix.hooks.session, cold: true }; });
			if (!front) await page.evaluate(watchSetupBoot, index === 1);
		}
		if (prefixTrace) await page.evaluate(traceGuestReads);
		if ((fillTrace || fillPairs) && index === 1) await page.evaluate(deferBackground);
		if (maintenance || prefixTrace || fillPairs) assert.notEqual(button, "#start", "this comparison needs the setup wizard");
		if (trial && later) await page.evaluate(delayMaintenance);
		else if (trial && trialUnits.length) await page.evaluate(maskMaintenance, trialUnits);
		const marks = {}, transfer = {};
		const start = performance.now(), before = server.count.bytes;
		function mark(name) {
			phase = name;
			if (bodyTrace || (sceneTrace && name === "answer")) transfer[name] = bodies.atMark();
			if (timed) marks[name] = {
				ms: Math.round(performance.now() - start), bytesSinceClick: server.count.bytes - before,
				bytesSinceAddress: server.count.bytes
			};
		}
		mark("install");
		probe?.click();
		await page.click(button);
		if (button !== "#start") {
			await until(page, 'document.querySelector("#setup").dataset.page === "ready" || document.body.dataset.view === "problem" || document.querySelector("#setup-no:not([hidden]), .trouble:not([hidden]) button")', 1200000);
			if (await page.locator("#setup").getAttribute("data-page") !== "ready") {
				const problem = page.locator("#problem:visible, #setup .trouble:visible").first();
				throw Error(await problem.innerText());
			}
			mark("ready");
			await page.click("#setup button.main");
		}
		await prompt(page);
		mark("prompt");
		if (waitAtPrompt) {
			if (trial) await sleep(3000);
			mark("input");
		}
		if (maintenance) {
			await type(page, 'uname -m; read t rest </proc/uptime; echo "U:$t R:$EPOCHREALTIME Z$((7*6))Z"', "/aarch64\\s+U:[0-9.]+ R:[0-9.]+ Z42Z/");
		} else await type(page, "uname -m; echo Z$((7*6))Z", "/aarch64\\s+Z42Z/");
		mark("answer");
		const measuredProbe = probe?.result();
		probe?.close();
		probe = null;
		page.context().off("request", trace);
		const pages = mode === "backup-pages" ? await backupPages(page) : null;
		const hardware = tenPairs ? await page.evaluate(() => ({
			logicalProcessors: navigator.hardwareConcurrency, browserMemoryGiB: navigator.deviceMemory ?? null
		})) : null;
		const prefix = prefixTrace ? prefixResult(await page.evaluate(takeLastSample), requests, !fillTrace && index === 1) : null;
		const recipe = await page.evaluate(() => {
			const r = window.bunix?.record;
			return r?.recipe?.features ?? r?.features ?? null;
		});
		if (choice === "text" && button !== "#start") {
			assert.ok(Array.isArray(recipe), "setup must report which features it installed");
			assert.ok(!recipe.includes("desktop"), "expected a text machine");
		}
		if (sceneTrace) {
			const scene = requests.filter(([, path]) => path.includes("/scene/"));
			if (skip) {
				assert.ok(await page.evaluate(() => window.skippedSceneViews > 0), "the control must skip a scene view");
				assert.equal(scene.length, 0, "the control requested scene files");
			} else {
				assert.ok(scene.some(([, path]) => path.endsWith("/stage.js")), "the comparison must load the scene");
			}
		}
		if (fillTrace || fillPairs) assert.deepEqual(recipe, [], "both visits must install text only");
		let offline;
		if ((fillTrace || fillPairs) && index === 1) {
			assert.equal(await page.evaluate(() => window.bunix.session.machine.stats.offline), false,
				"the test needs an incomplete image at the answer");
			await page.evaluate(() => window.bunix.session.machine.fetchRest());
			await until(page, "window.bunix.session.machine.stats?.offline", 300000);
			await page.context().setOffline(true);
			await type(page, "tar --version >/dev/null && echo Cached$((13*7))OK", "/Cached91OK/");
			offline = true;
		}
		let boot;
		if (bootTrace) {
			const boots = await page.evaluate(front => front ? [{ fresh: true, how: window.bunix.session.how }] : window.setupBoots, front);
			const prepared = front ? index === 0 : index === 1;
			boot = bootResult(boots, prepared ? "source" : "booted", requests, releases[index]);
		}
		let activity;
		if (maintenance) {
			assert.deepEqual(recipe, [], "the two visits must install text only");
			const terminal = await page.evaluate(TEXT);
			const stamp = /aarch64\s+U:(\d+(?:\.\d+)?) R:(\d+\.\d+) Z42Z/.exec(terminal);
			assert.ok(stamp, "missing guest uptime at the answer");
			const wallSeconds = Number(stamp[2]);
			activity = await maintenanceLog(page, trial ? trialUnits : [], Number(stamp[1]), wallSeconds);
			if (trial && later) activity.finished = await verifyLater(page, activity, wallSeconds);
		}
		return { browser: context.browser().version(), recipe, ...(bodies ? { transfer } : {}), ...(pages ? { pages } : {}), ...(measuredProbe ? { probe: measuredProbe } : {}), ...(boot ? { boot } : {}), ...(hardware ? { hardware } : {}), ...(prefix ? { prefix } : {}), ...(offline ? { offline } : {}), ...(activity ? { activity } : {}), ...(sceneTrace ? { dynamicScene: !skip } : {}), ...(timed ? { marks } : {}), ...(!tenPairs ? { requests } : {}) };
	} finally {
		bodies?.close();
		probe?.close();
		try { await context?.close(); } finally { server.stop(); }
	}
}

for (let pair = batch?.first ?? 1; pair <= (batch?.last ?? pairs); pair++) {
	for (const index of pair % 2 ? [0, 1] : [1, 0]) {
		const result = await visit(dirs[index], index);
		if (tenPairs) results[index].push(result.marks.answer);
		if (sceneTrace) {
			const release = releases[index], image = release.systems[release.system].image;
			const requests = sceneRequests(result.requests, image, release.parts[image].piece);
			const { roles, files } = result.transfer.answer;
			const disputedBytes = Object.fromEntries(Object.keys(requests.firstRequest).map(name =>
				[name, files[`/c/${image}/${name}`] ?? 0]));
			sceneVisits.push({ pair, dynamicScene: result.dynamicScene, ...result.marks.answer,
				...requests, bodyBytes: roles, disputedBytes });
		}
		const row = { pair, site: index ? "B" : "A", build: builds[index], ...result };
		if (goal) {
			// Keep every first answer in the short log that Windows returns.
			row.marks = { answer: result.marks.answer };
			records.push(row);
		}
		if (sceneTrace) delete row.transfer; // The final table keeps the byte counts for each visit.
		console.log(JSON.stringify(row));
		if (probeTrace) {
			const expected = { beforeClick: 1, afterClick: index ? 0 : 1, finished: index ? 1 : 2 };
			assert.deepEqual(result.probe.counts, [expected, expected], "the candidate must reuse both measured pieces through the answer");
		}
	}
}

if (sceneTrace) console.log(JSON.stringify({ build: builds[0], sceneVisits }));

if (tenPairs && !batch) {
	const medians = answerMedians(results);
	const summary = { builds, pairs, median: medians };
	console.log(JSON.stringify(summary));
	if (goal) checkPairs(goal, builds, [...records, summary]);
}

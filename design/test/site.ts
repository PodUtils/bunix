// SPDX-License-Identifier: 0BSD
// Run against the directory made by app/build.sh page.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { buildSync } from "esbuild";
import { chromium, type Page } from "playwright-core";
import { listen, siteServer } from "../../app/serve.ts";
import { words } from "../../app/src/words.ts";
import { checkSetupSpace } from "../site/test/setup-space.ts";
import { savedFile } from "../site/test/saved-file.ts";

// The browser suite runs the same packer without starting a guest.
function buildFixture(dir: string): string {
	const repo = resolve(import.meta.dirname, "../.."), work = join(dir, "work"), out = join(dir, "out");
	mkdirSync(work);
	symlinkSync(join(repo, "app/.work/sdk"), join(work, "sdk"), "junction");
	copyFileSync(join(repo, "app/.work/codec.wasm"), join(work, "codec.wasm"));
	const kernel = join(dir, "kernel.wasm"), image = join(dir, "test.erofs");
	const bytes = Buffer.alloc(4096);
	writeFileSync(image, bytes);
	writeFileSync(kernel, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
	writeFileSync(join(dir, "test.json"), JSON.stringify({
		schema: "podos-machine-1", engine: "unkernel", arch: "arm64", cmdline: "console=hvc0",
		root: { id: "reading-test", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") },
		disks: { base: { label: "kwroot" }, changes: { label: "kwdata" } },
		agent: { path: "/usr/lib/podos/guest", version: 2, limits: { ready: 120, serve: 0, stop: 30 } },
	}));
	const src = JSON.parse(readFileSync(join(repo, "app/systems/debian/system.json"), "utf8"));
	writeFileSync(join(dir, "system.json"), JSON.stringify({ ...src, id: "reading" }));
	execFileSync("sh", [join(repo, "app/build.sh"), "page"], {
		cwd: repo, stdio: "inherit", env: {
			...process.env, WORK: work, OUT: out, SYSTEMS: dir, IMAGE: image, UNKERNEL_WASM: kernel,
			IMAGE_READING: image, KERNEL_READING: kernel, PACKS: "", DESKTOP: "", GOLDEN_TRIAL: "",
		},
	});
	return out;
}
const temp = process.argv[2] ? null : mkdtempSync(join(tmpdir(), "bunix-reading-"));
if (temp) process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
const out = temp ? buildFixture(temp) : resolve(process.argv[2]!);
const site = JSON.parse(readFileSync(join(out, "site.json"), "utf8")) as { build: string };
let updatedGuide = false, stalledGuide = false;
const server = siteServer(out, { first(_req, res, path) {
	if (stalledGuide && path === "/help/saving/") {
		const late = setTimeout(() => { res.writeHead(503); res.end(); }, 10000);
		res.on("close", () => clearTimeout(late));
		return true;
	}
	if (updatedGuide && path === "/help/saving/") {
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
		res.end("<!doctype html><title>Updated guide</title><h1>Updated guide</h1>");
		return true;
	}
	return false;
} });
const mount = "/test/bunix";
server.prependListener("request", req => {
	if (req.url?.startsWith(mount + "/")) req.url = req.url.slice(mount.length);
});
const origin = `http://127.0.0.1:${await listen(server)}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
async function checkReadingPages(page: Page): Promise<void> {
	const archive = JSON.parse(readFileSync(join(out, "p", site.build, "help-pages.json"), "utf8")) as { pages: Record<string, string> };
	const paths = Object.keys(archive.pages);
	let views = 0;
	for (const width of [360, 1366, 2560]) {
		await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
		for (const colorScheme of ["light", "dark"] as const) {
			await page.emulateMedia({ colorScheme });
			for (const path of paths) {
				await page.goto(origin + "/" + path);
				const issues = await page.evaluate(async () => {
					await document.fonts.ready;
					const issues: string[] = [];
					if (document.documentElement.scrollWidth > innerWidth) issues.push("horizontal scroll");
					const headings = [...document.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")].filter(h => h.checkVisibility());
					if (headings.filter(h => h.tagName === "H1").length !== 1) issues.push("main heading");
					let level = 0;
					for (const h of headings) {
						const next = Number(h.tagName.slice(1));
						if (next > level + 1) issues.push("skipped heading " + h.innerText);
						level = next;
					}
					function luminance(css: string): number {
						const values = css.match(/[0-9.]+/g);
						if (!values || values.length < 3) throw Error("Unresolved text or background colour: " + css);
						const rgb = values.slice(0, 3).map(n => Number(n) / 255);
						return rgb.reduce((sum, c, i) => sum + [0.2126, 0.7152, 0.0722][i]! * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), 0);
					}
					const ratios = new Map<string, number>();
					for (const e of document.querySelectorAll<HTMLElement>("body *")) {
						if (!e.checkVisibility() || ![...e.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
						const style = getComputedStyle(e);
						let parent: Element | null = e;
						let background = "rgb(255, 255, 255)";
						while (parent) {
							const color = getComputedStyle(parent).backgroundColor;
							if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") { background = color; break; }
							parent = parent.parentElement;
						}
						const pair = style.color + background;
						if (!ratios.has(pair)) {
							const a = luminance(style.color), b = luminance(background);
							ratios.set(pair, (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05));
						}
						if (ratios.get(pair)! < 4.5) issues.push("contrast " + e.tagName + " " + pair);
					}
					const field = document.querySelector<HTMLInputElement>("#find");
					if (field?.checkVisibility() && field.placeholder) {
						const a = luminance(getComputedStyle(field, "::placeholder").color);
						const b = luminance(getComputedStyle(field).backgroundColor);
						if ((Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05) < 4.5) issues.push("search hint contrast");
						if (field.scrollWidth > field.clientWidth && !field.value) issues.push("search hint overflows");
					}
					return [...new Set(issues)];
				});
				assert.deepEqual(issues, [], `${path} at ${width} px in ${colorScheme}`);
				views++;
			}
		}
	}
	await page.goto(origin + "/help/saving/");
	await page.emulateMedia({ media: "print" });
	assert.ok(await page.locator("article h1").isVisible());
	assert.ok(await page.locator(".doc-index").isHidden());
	await page.goto(origin + "/help/");
	const printLink = page.locator(".directory a").first();
	const printColor = await printLink.evaluate(a => getComputedStyle(a).color);
	assert.ok(["rgb(0, 0, 0)", "rgb(31, 76, 86)"].includes(printColor), `directory links print in dark ink: ${printColor}`);
	await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".guide-start img")].every(img =>
		img.complete && img.currentSrc.endsWith("-light.webp")), undefined, { timeout: 3000 });
	console.log(`${paths.length} pages, ${views} layouts checked for width, headings and text contrast.`);
}

try {
	const reading = await browser.newPage();
	await checkReadingPages(reading);
	await reading.close();
	const context = await browser.newContext({ viewport: { width: 360, height: 800 } });
	const page = await context.newPage();
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	const response = await page.goto(origin + "/help/");
	assert.equal(response?.status(), 200, "the packed site must serve /help/");
	assert.equal(response.headers()["cross-origin-opener-policy"], "same-origin");
	assert.equal(response.headers()["cross-origin-embedder-policy"], "require-corp");
	assert.equal(await page.locator("h1").innerText(), "Help");
	assert.equal(await page.locator("[data-preview-site]").count(), 0);
	assert.equal(await page.locator('a[href*="/examples/"]').count(), 0);

	// Both starting choices should have room for a readable picture on a phone.
	const clear = page.getByRole("button", { name: "Clear search", includeHidden: true });
	assert.ok(await page.locator('#search-help button[type="reset"]').isHidden(), "an empty search needs no Clear button");
	const starts = page.locator(".guide-start li");
	const first = await starts.nth(0).boundingBox(), second = await starts.nth(1).boundingBox();
	assert.ok(first && second && second.y >= first.y + first.height - 1, "the illustrated guides fit at reading width on a phone");
	await page.setViewportSize({ width: 1366, height: 768 });
	const directory = await page.locator(".directory").boundingBox();
	const desktop = await starts.nth(0).boundingBox(), terminal = await starts.nth(1).boundingBox();
	assert.ok(directory && desktop && terminal);
	assert.ok(Math.abs(directory.x - (1366 - directory.x - directory.width)) < 20, "the help directory is centred");
	assert.ok(Math.abs(desktop.width - terminal.width) < 2);
	assert.ok(Math.abs(directory.x + directory.width - terminal.x - terminal.width) < 3, "both guide choices share the directory width");
	const groups = page.locator(".directory > section");
	const daily = await groups.nth(0).boundingBox(), care = await groups.nth(1).boundingBox();
	assert.ok(daily && care && Math.abs(daily.y - care.y) < 2 && care.x >= daily.x + daily.width, "two directory groups share the first row");
	await page.setViewportSize({ width: 360, height: 800 });

	await page.keyboard.press("Tab");
	assert.equal(await page.locator(":focus").getAttribute("href"), "#content");
	await page.keyboard.press("Enter");
	assert.equal(await page.evaluate(() => document.activeElement?.id), "content");
	const search = page.getByRole("searchbox");
	await search.fill("disk-full");
	assert.ok(await clear.isVisible());
	const formBounds = await page.locator("#search-help").boundingBox(), fieldBounds = await search.boundingBox();
	assert.ok(formBounds && fieldBounds && Math.abs(formBounds.width - fieldBounds.width) < 2, "the typed search keeps the whole phone width");
	const result = page.locator("#matches a").filter({ hasText: "The drive is full" });
	await result.waitFor();
	await page.getByRole("button", { name: "Clear search" }).click();
	assert.equal(await search.inputValue(), "");
	await page.waitForFunction(() => document.getElementById("matches")!.children.length === 0 &&
		document.getElementById("match-status")!.textContent === "", undefined, { timeout: 3000 });
	assert.ok(await search.evaluate(field => field === document.activeElement), "clearing search returns the keyboard to the field");
	await search.fill("disk-full");
	await result.waitFor();
	await result.focus();
	await page.keyboard.press("Enter");
	await page.waitForURL("**/help/faults/disk-full/");
	assert.equal(await page.locator("article h2").first().innerText(), "Is anything lost?");

	for (const code of Object.keys(words.codes)) {
		const response = await page.goto(`${origin}/help/faults/${code}/`);
		assert.equal(response?.status(), 200, code);
		assert.equal(await page.locator("h1").count(), 1, code);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), code);
	}

	// Keep the latest two earlier builds. Check the production worker while a guide is open.
	const prefix = "bunix-shell-";
	const earlier = ["000000000001", "000000000002", "000000000003"];
	await page.evaluate(async ({ prefix, earlier }) => {
		for (const [i, build] of earlier.entries()) {
			const cache = await caches.open(prefix + build);
			await cache.put("/installed-at", new Response(String(i + 1)));
		}
	}, { prefix, earlier });

	// Install the product worker without booting Linux. Visit a different guide offline.
	await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.register("/sw.js");
		const installing = registration.installing;
		if (installing) await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(Error(`Worker install timed out in ${installing.state}`)), 30000);
			function changed() {
				if (installing!.state !== "activated" && installing!.state !== "redundant") return;
				clearTimeout(timer);
				installing!.removeEventListener("statechange", changed);
				if (installing!.state === "redundant") reject(Error("The product worker failed to install"));
				else resolve();
			}
			installing.addEventListener("statechange", changed);
			changed();
		});
	});
	const kept = await page.evaluate(() => caches.keys());
	assert.ok(!kept.includes(prefix + earlier[0]), "an open guide allowed the unused oldest build to be removed");
	assert.ok(kept.includes(prefix + earlier[1]) && kept.includes(prefix + earlier[2]), "the two rollback builds stay");

	// A first installation takes control on the next navigation.
	await page.reload();
	assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), "the guide uses the active product worker");
	updatedGuide = true;
	await page.goto(origin + "/help/saving/");
	assert.equal(await page.locator("h1").innerText(), "Updated guide", "an installed worker shows newly published HTML");
	updatedGuide = false;
	stalledGuide = true;
	try {
		await page.goto(origin + "/help/saving/", { timeout: 4500 });
		assert.equal(await page.locator("h1").innerText(), "Save a copy and move to another PC");
	} finally { stalledGuide = false; }
	const examplePictures = ["desktop-light.webp", "desktop-dark.webp", "relief-light.webp", "relief-dark.webp"];
	const references = ["app.js", "app.css", "help-pages.json"].map(f => readFileSync(join(out, "p", site.build, f), "utf8"))
		.concat(readFileSync(join(out, "manifest.webmanifest"), "utf8")).join("\n");
	assert.ok(examplePictures.some(name => !references.includes(name)), "exercise an unused picture");
	for (const name of examplePictures) {
		const path = `/p/${site.build}/${name}`;
		assert.equal((await page.request.get(origin + path)).status(), 200, `keep the published picture ${name}`);
		assert.equal(await page.evaluate(async path => Boolean(await caches.match(path)), path), references.includes(name),
			`the startup cache should include ${name} only when this build uses it`);
	}
	await context.setOffline(true);
	await page.goto(origin + "/help/saving/");
	assert.equal(await page.locator("h1").innerText(), "Save a copy and move to another PC");
	await page.goto(origin + "/help/");
	await search.fill("disk-full");
	await result.waitFor();
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto(origin + "/help/first-steps/");
	await page.waitForFunction(() => {
		const picture = document.querySelector<HTMLImageElement>(".prose figure img");
		return picture?.complete && picture.naturalWidth === 800 && picture.currentSrc.endsWith("firefox-dark.webp");
	});
	assert.deepEqual(errors, []);
	const product = await browser.newPage();
	const fixture = buildSync({
		stdin: {
			resolveDir: resolve(import.meta.dirname, "../.."),
			contents: `import { showProblems, notice, dropNotice, show } from "./app/src/ui.ts";
				import { attachPageHelp } from "./app/src/help.ts";
				import { drawFrame } from "./app/src/setup/frame.ts";
				import { text } from "./app/src/setup/words.ts";
				import { drawChoice, OwnProgress } from "./app/src/setup/own-page.ts";
				const setup = document.getElementById("setup");
				addEventListener("test-import", () => drawChoice(setup, {name:"", no:""}, () => {}, () => {}));
				addEventListener("test-import-progress", () => new OwnProgress(setup, () => {}));
				attachPageHelp(() => null);
				showProblems("Startup checks", ["space", "disk-full", "state"].map(id => ({id, stops:true, text:id, steps:[]})));
				addEventListener("test-notice", e => notice(e.detail, "A notice"));
				addEventListener("test-programs-finished", () => {
					dropNotice();
					drawFrame(document.getElementById("setup"), ["features","progress"], "ready", {
						title: text.programs.done, body: [], main: { text:text.programs.back, run:() => show("machine") }
					});
					show("setup");
				});`,
		},
		bundle: true, format: "esm", write: false,
	}).outputFiles[0]!.text;
	await product.route("**/p/*/app.js", route => route.fulfill({ contentType: "text/javascript", body: fixture }));
	await product.goto(origin + "/");
	for (const [id, guide] of [["space", "space"], ["disk-full", "disk-full"], ["state", "unknown"]] as const) {
		const href = await product.locator(`[data-problem="${id}"] a`).evaluateAll(links => links.map(link => (link as HTMLAnchorElement).href));
		assert.deepEqual(href, [`${origin}/help/faults/${guide}/`], `startup problem ${id}`);
	}
	for (const [id, route] of Object.entries({
		disk: "faults/disk-failed", space: "faults/disk-full", "relay-down": "internet", relay: "internet",
		open: "saving", save: "saving", leave: "computers", desktop: "first-steps",
		"programs-wait": "programs", programs: "programs", silent: "faults/content-offline",
		keep: "saving", cold: "saving", back: "saving",
	})) {
		await product.evaluate(id => dispatchEvent(new CustomEvent("test-notice", { detail: id })), id);
		const href = await product.locator("#notice a").evaluateAll(links => links.map(link => (link as HTMLAnchorElement).href));
		assert.deepEqual(href, [`${origin}/help/${route}/`], `notice ${id}`);
	}
	await product.evaluate(() => {
		Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
		dispatchEvent(new Event("test-programs-finished"));
	});
	await product.keyboard.press("Alt+Shift+F1");
	const finished = product.locator("#page-help");
	assert.ok(await finished.isVisible());
	assert.equal(await finished.locator("[data-guide]").getAttribute("href"), "help/programs/", "completed program changes have their own next action");
	assert.match(await finished.innerText(), /Back to Linux/);
	await product.evaluate(() => dispatchEvent(new Event("test-import")));
	await finished.getByRole("heading", { name: words.panel.ownChoice[0] }).waitFor();
	await product.locator("#own-get").click();
	await finished.getByText("That isn't the name of a container image.", { exact: false }).waitFor();
	assert.equal(await finished.locator("[data-guide]").getAttribute("href"), "help/own-linux/");
	await product.evaluate(() => dispatchEvent(new Event("test-import-progress")));
	await finished.getByText(words.panel.ownProgress[1]).waitFor();
	await product.keyboard.press("Escape");
	assert.ok(await finished.isHidden());
	await product.close();
	const mounted = await browser.newPage();
	await mounted.goto(origin + mount + "/help/");
	await mounted.getByRole("searchbox").fill("disk-full");
	const match = mounted.locator("#matches a").filter({ hasText: "The drive is full" });
	await match.waitFor();
	assert.equal(await match.evaluate(a => (a as HTMLAnchorElement).href), origin + mount + "/help/faults/disk-full/");
	const launched = await browser.newPage();
	await launched.addInitScript(() => {
		Object.defineProperty(window, "launchQueue", { configurable: true, value: {
			setConsumer(consume: (p: { files: { name: string; kind: string; getFile(): Promise<File> }[] }) => void) {
				document.documentElement.dataset.fileConsumer = "ready";
				consume({ files: [{ name: "letter.bunix", kind: "file", async getFile() { return new File(["incomplete"], "letter.bunix"); } }] });
				window.addEventListener("test-file-launch", event => {
					consume({ files: [(event as CustomEvent<FileSystemFileHandle>).detail] });
				});
			},
		} });
	});
	await launched.goto(origin + "/?home&open-file");
	await launched.locator("#setup-file").waitFor({ timeout: 60000 }).catch(async error => {
		const state = await launched.locator("body").innerText();
		throw new Error(`The file launch did not reach welcome at ${launched.url()}\n${state}`, { cause: error });
	});
	assert.equal(await launched.locator("html").getAttribute("data-file-consumer"), "ready", "the installed app receives the saved file");
	await launched.getByText(words.badFile, { exact: true }).waitFor();
	assert.equal(await launched.evaluate(async () => {
		const app = (window as unknown as { bunix: { machines: { list(): Promise<unknown[]> } } }).bunix;
		return (await app.machines.list()).length;
	}), 0);
	const saved = Buffer.from(await (await savedFile(42)).arrayBuffer()).toString("base64");
	await launched.evaluate(async bytes => {
		const root = await navigator.storage.getDirectory();
		const handle = await root.getFileHandle("work.bunix", { create: true });
		const writer = await handle.createWritable();
		await writer.write(Uint8Array.from(atob(bytes), c => c.charCodeAt(0)));
		await writer.close();
		window.dispatchEvent(new CustomEvent("test-file-launch", { detail: handle }));
	}, saved);
	await launched.locator("#d-ask[open]").waitFor();
	assert.equal(await launched.locator("#open-source").innerText(), "work.bunix");
	assert.equal(await launched.locator("#ask-yes").innerText(), words.openYes);
	await launched.locator("#d-ask button[value=close]").click();
	assert.equal(await launched.evaluate(async () => {
		const app = (window as unknown as { bunix: import("../../app/src/main.ts").App }).bunix;
		return (await app.machines.list()).length;
	}), 0, "cancelling the file launch leaves the library empty");
	await launched.goto(origin + "/?new");
	await launched.locator("#setup-file").waitFor();
	// Supply both connection reports even on a PC that has only loopback.
	// The guide archive and search above are tested with requests actually offline.
	const connection = (offline: boolean) => launched.evaluate(down => {
		Object.defineProperty(navigator, "onLine", { configurable: true, value: !down });
		window.dispatchEvent(new Event(down ? "offline" : "online"));
	}, offline);
	await connection(false);
	const panel = launched.locator("#page-help"), topHelp = launched.locator("#help-top");
	await topHelp.click({ timeout: 3000 });
	assert.ok(await panel.isVisible(), "help opens on the welcome page");
	const welcomeRoute = await launched.evaluate(() => {
		const app = (window as unknown as { bunix: import("../../app/src/main.ts").App }).bunix;
		const systems = Object.values(app.newest!.systems);
		if (systems.some(system => system.desktop && system.features?.desktop && system.features.browser)) return "help/first-steps/";
		return systems.some(system => system.desktop && system.features?.desktop) ? "help/programs/" : "help/text-only/";
	});
	if (welcomeRoute !== "help/first-steps/") {
		assert.match(await panel.innerText(), /(?:does not|doesn’t|doesn't) offer Firefox/i, "tell the reader when this setup cannot install Firefox");
	}
	assert.equal(await panel.locator("[data-guide]").getAttribute("href"), welcomeRoute);
	assert.equal(await launched.locator(":focus").getAttribute("id"), "page-help-title");
	await connection(true);
	await launched.waitForFunction(() => document.querySelector("#page-help [data-guide]")?.getAttribute("href") === "help/internet/");
	await connection(false);
	await launched.waitForFunction(route => document.querySelector("#page-help [data-guide]")?.getAttribute("href") === route, welcomeRoute);
	await launched.keyboard.press("Escape");
	assert.ok(await panel.isHidden());
	assert.equal(await topHelp.getAttribute("aria-expanded"), "false");
	assert.ok(await topHelp.evaluate(link => link === document.activeElement));
	await checkSetupSpace(launched);
	// Exercise the machine bar in the built page without booting a guest in this fixture.
	await launched.evaluate(() => {
		document.body.dataset.view = "machine";
		document.getElementById("notice")!.hidden = true;
		document.getElementById("desktop")!.hidden = true;
		document.getElementById("s-net")!.dataset.state = "on";
	});
	const barHelp = launched.locator("#help-machine");
	await launched.bringToFront();
	await launched.evaluate(async () => {
		const machine = document.getElementById("machine")!;
		await document.fonts.ready;
		const heights = [machine.getBoundingClientRect().height];
		new ResizeObserver(() => {
			const height = machine.getBoundingClientRect().height;
			if (height !== heights.at(-1)) heights.push(height);
			machine.dataset.helpHeights = JSON.stringify(heights);
		}).observe(machine);
	});
	await barHelp.focus();
	await launched.keyboard.press("Enter");
	assert.ok(await panel.isVisible());
	assert.equal(await panel.locator("[data-guide]").getAttribute("href"), "help/text-only/");
	assert.ok(await panel.locator("#page-help-keys").innerText());
	await launched.evaluate(() => { document.getElementById("m-desktop")!.hidden = false; });
	await launched.waitForFunction(() => document.getElementById("page-help-text")!.textContent!.includes("“Start desktop”"));
	await launched.evaluate(() => { document.getElementById("m-desktop")!.hidden = true; });
	await launched.waitForFunction(() => document.querySelector("#page-help [data-guide]")?.getAttribute("href") === "help/text-only/");
	const bounds = await launched.locator("#machine, #bar, #page-help").evaluateAll(elements =>
		Object.fromEntries(elements.map(e => [e.id, { top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom }])));
	assert.ok(bounds.machine!.bottom <= bounds.bar!.top + 1);
	assert.ok(bounds.bar!.bottom <= bounds["page-help"]!.top + 1);
	await launched.evaluate(() => { document.getElementById("s-net")!.dataset.state = "down"; });
	await launched.waitForFunction(() => document.querySelector("#page-help [data-guide]")?.getAttribute("href") === "help/internet/");
	// The observer can receive opening and closing in one frame on a fast PC.
	// Keep Help open until it has measured the space Linux actually uses.
	const waitForHeight = (count: number) => launched.waitForFunction(min => {
		const machine = document.getElementById("machine")!;
		const heights: number[] = JSON.parse(machine.dataset.helpHeights ?? "[]");
		return heights.length >= min && heights.at(-1) === machine.getBoundingClientRect().height;
	}, count, { timeout: 5000 });
	await waitForHeight(2);
	await launched.keyboard.press("Escape");
	assert.ok(await panel.isHidden());
	assert.ok(await barHelp.evaluate(link => link === document.activeElement));
	await waitForHeight(3);
	const heights: number[] = JSON.parse(await launched.locator("#machine").getAttribute("data-help-heights") ?? "[]");
	assert.equal(heights.length, 3, `opening and closing Help resized Linux ${heights.length - 1} times`);
	assert.equal(heights[0], heights[2], "closing Help restores the original height");
	assert.ok(heights[1]! < heights[0]!);
	// Give the production home three records in this disposable browser profile.
	const homeSystem = await launched.evaluate(async () => {
		const { machines, content, site } = (window as unknown as { bunix: import("../../app/src/main.ts").App }).bunix;
		const release = await content.release(site.release);
		for (const [i, title] of ["Work", "Practice", "Reading notes"].entries()) {
			const r = await machines.create({ system: release.system, release, title });
			await machines.save({ ...r, state: "ready", used: Date.now() - i * 86400000, features: i === 1 ? [] : ["desktop"] });
		}
		return release.system;
	});
	await launched.setViewportSize({ width: 1366, height: 768 });
	await launched.goto(origin + "/?home");
	await launched.locator("#home-title").waitFor();
	assert.equal(await launched.locator("#home-first-name").innerText(), "Work");
	const rows = launched.locator("#home .machines");
	assert.equal(await rows.locator("li").count(), 2);
	const box = await rows.boundingBox();
	assert.ok(box && box.width > 1000, `At 1366 px the computer rows have only ${box?.width} px`);
	if (homeSystem === "debian") {
		const picture = launched.locator("#sheet .rr-stack:visible").first();
		await picture.waitFor();
		for (const width of [1366, 1920]) {
			await launched.setViewportSize({ width, height: 800 });
			await launched.evaluate(async () => {
				await document.fonts.ready;
				await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
			});
			const frame = await picture.boundingBox(), list = await rows.boundingBox();
			assert.ok(frame && list && frame.y + frame.height <= list.y, `the picture overlaps the computer rows at ${width} px`);
		}
	}
	await launched.setViewportSize({ width: 360, height: 800 });
	assert.ok(await launched.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	for (const row of await rows.locator("li").all()) {
		assert.ok(await row.getByRole("button", { name: /^Open:/ }).isVisible());
		assert.ok(await row.getByRole("button", { name: /^Delete:/ }).isVisible());
	}
	await launched.close();
	await mounted.close();
	console.log(`Help passed on build ${site.build}, including offline navigation and search.`);
} finally {
	await browser.close();
	await new Promise<void>(done => server.close(() => done()));
}

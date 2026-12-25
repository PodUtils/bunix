// SPDX-License-Identifier: 0BSD
// Exercise the installed app in a disposable Chromium or Edge profile.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { listen, siteServer } from "../../../app/serve.ts";
import { savedFile } from "../../../app/test/storage/base-file.ts";

const out = process.argv[2] || process.env.OUT;
if (!out) throw Error("Pass the packed site directory.");
const root = await mkdtemp(join(tmpdir(), "bunix-installed-"));
let transferred = 0;
const server = siteServer(resolve(out), { onSent(_path, bytes) { transferred += bytes; } });
const origin = `http://127.0.0.1:${await listen(server)}`;
const manifestId = origin + "/";
const env = { ...process.env };
if (process.platform === "linux") {
	env.HOME = root;
	for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"]) {
		env[key] = join(root, key);
		await mkdir(env[key]);
	}
}

async function resourceBytes(dir) {
	let entries;
	try { entries = await readdir(dir, { withFileTypes: true }); }
	catch (error) { if (error.code === "ENOENT") return 0; throw error; }
	let total = 0;
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) total += await resourceBytes(path);
		else if (entry.isFile()) total += (await stat(path)).size;
	}
	return total;
}

let context, session, installed = false;
async function opened(query) {
	const end = Date.now() + 30000;
	do {
		const page = context.pages().find(p => {
			const url = new URL(p.url());
			return url.origin === origin && url.searchParams.has(query);
		});
		if (page) return page;
		await delay(100);
	} while (Date.now() < end);
	throw Error(`The app did not open ${query}.`);
}

async function unavailable() {
	try { await session.send("PWA.launch", { manifestId }); }
	catch (error) {
		assert.match(error.message, /Protocol error \(PWA\.launch\)/);
		return error.message;
	}
	assert.fail("The browser launched an application that should be absent.");
}

try {
	context = await chromium.launchPersistentContext(join(root, "profile"), {
		executablePath: process.env.CHROME, env, headless: process.env.HEADED !== "1",
		args: ["--no-sandbox", "--disable-background-networking"],
	});
	const reader = await context.newPage();
	await reader.goto(origin + "/help/");
	session = await context.newCDPSession(reader);
	console.log((await session.send("Browser.getVersion")).product);
	assert.deepEqual((await session.send("Page.getInstallabilityErrors")).installabilityErrors, []);
	const beforeInstall = await unavailable();
	await reader.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const file = await root.getFileHandle("install-test.txt", { create: true });
		const writer = await file.createWritable();
		await writer.write("kept in this browser");
		await writer.close();
	});
	const resources = join(root, "profile", "Default", "Web Applications", "Manifest Resources");
	const beforeBytes = await resourceBytes(resources);
	await reader.waitForLoadState("networkidle");
	transferred = 0;
	const began = performance.now();
	await session.send("PWA.install", { manifestId, installUrlOrBundleUrl: origin + "/help/" });
	installed = true;
	const installMs = Math.round(performance.now() - began), installBodyBytes = transferred;
	const storedBytes = (await resourceBytes(resources)) - beforeBytes;
	const { fileHandlers } = await session.send("PWA.getOsAppState", { manifestId });
	assert.ok(fileHandlers.some(h => h.action === origin + "/?home&open-file" &&
		h.accepts.some(a => a.fileExtensions.includes(".bunix"))));

	await session.send("PWA.changeAppUserSettings", { manifestId, displayMode: "standalone" });
	const started = performance.now();
	await session.send("PWA.launch", { manifestId, url: origin + "/help/?window-check" });
	const guide = await opened("window-check");
	await guide.getByRole("heading", { name: "Help", exact: true }).waitFor();
	await guide.waitForFunction(() => matchMedia("(display-mode: standalone)").matches);
	await guide.evaluate(() => document.fonts.ready);
	const launchMs = Math.round(performance.now() - started);
	const guideSession = await context.newCDPSession(guide);
	const heap = await guideSession.send("Runtime.getHeapUsage");
	console.log(JSON.stringify({ installMs, installBodyBytes, manifestResourceBytes: storedBytes, launchMs, guideHeapKiB: Math.round(heap.usedSize / 1024) }));

	const path = join(root, "work.bunix"), bytes = Buffer.from(await (await savedFile(42)).arrayBuffer());
	await writeFile(path, bytes);
	const launch = await session.send("PWA.launchFilesInApp", { manifestId, files: [path] });
	assert.equal(launch.targetIds.length, 1);
	const file = await opened("open-file");
	await file.locator("#d-open[open]").waitFor({ timeout: 60000 });
	assert.ok(await file.locator("#open-copy").isChecked());
	assert.ok((await file.locator("#d-open").innerText()).includes("work.bunix"), "the reader can identify the file before consenting");
	if (process.env.PICTURES) {
		await mkdir(process.env.PICTURES, { recursive: true });
		await file.screenshot({ path: join(process.env.PICTURES, "installed-file.png") });
	}
	await file.locator("#d-open button[value=close]").click();
	assert.equal(await file.evaluate(async () => (await window.bunix.machines.list()).length), 0);
	await file.close();
	await guide.close();
	await session.send("PWA.uninstall", { manifestId });
	installed = false;
	assert.equal(await unavailable(), beforeInstall, "uninstall restores the original launch behavior");
	assert.deepEqual(await readFile(path), bytes);
	const stored = await reader.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		try { return await (await (await root.getFileHandle("install-test.txt")).getFile()).text(); }
		catch (error) { if (error.name === "NotFoundError") return null; throw error; }
	});
	console.log("Browser storage marker after uninstall", stored === "kept in this browser" ? "present" : "absent");
	console.log("Standalone Help opened. A .bunix file reached confirmation. Cancel and uninstall preserved the saved file.");
} finally {
	try { if (installed) await session.send("PWA.uninstall", { manifestId }); }
	finally {
		await context?.close();
		await new Promise(done => server.close(done));
		await rm(root, { recursive: true, force: true, maxRetries: 3 });
	}
}

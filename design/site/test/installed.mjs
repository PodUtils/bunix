// SPDX-License-Identifier: 0BSD
// Exercise the installed app in a disposable Chromium or Edge profile.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { listen, siteServer } from "../../../app/serve.ts";
import { openWindowsFile } from "./windows-file.mjs";
import { savedFile } from "./saved-file.ts";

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
async function opened(url, except) {
	const end = Date.now() + 30000;
	do {
		const page = context.pages().find(p => p !== except && p.url() === url);
		if (page) return page;
		await delay(100);
	} while (Date.now() < end);
	throw Error(`The app did not open ${new URL(url).pathname}.`);
}

async function unavailable() {
	try { await session.send("PWA.launch", { manifestId }); }
	catch (error) {
		assert.match(error.message, /Protocol error \(PWA\.launch\)/);
		return error.message;
	}
	assert.fail("The browser launched an application that should be absent.");
}

async function cancelFile(page, picture) {
	await page.locator("#d-ask[open]").waitFor({ timeout: 60000 });
	assert.equal(await page.locator("#ask-yes").innerText(), "Open saved copy");
	assert.equal(await page.locator("#open-source").innerText(), "work.bunix");
	if (process.env.PICTURES) {
		await mkdir(process.env.PICTURES, { recursive: true });
		await page.screenshot({ path: join(process.env.PICTURES, picture) });
	}
	await page.locator("#d-ask button[value=close]").click();
	assert.equal(await page.evaluate(async () => (await window.bunix.machines.list()).length), 0);
}

try {
	context = await chromium.launchPersistentContext(join(root, "profile"), {
		executablePath: process.env.CHROME, env, headless: process.env.HEADED !== "1" && process.platform !== "win32",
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
	// Install from the open page as a reader does from the browser menu.
	await session.send("PWA.install", { manifestId });
	installed = true;
	const installMs = Math.round(performance.now() - began), installBodyBytes = transferred;
	const storedBytes = (await resourceBytes(resources)) - beforeBytes;
	const { fileHandlers } = await session.send("PWA.getOsAppState", { manifestId });
	const fileAction = origin + "/?home&open-file";
	assert.ok(fileHandlers.some(h => h.action === fileAction &&
		h.accepts.some(a => a.fileExtensions.includes(".bunix"))));

	await session.send("PWA.changeAppUserSettings", { manifestId, displayMode: "standalone" });
	console.log("Installed from the open Help page. Chose a separate window.");
	const started = performance.now();
	const manifest = JSON.parse(await readFile(join(out, "manifest.webmanifest"), "utf8"));
	const shortcut = manifest.shortcuts.find(s => s.name === "Help");
	assert.ok(shortcut, "the installed app offers Help");
	const help = new URL(shortcut.url, manifestId).href;
	await session.send("PWA.launch", { manifestId, url: help });
	const guide = await opened(help, reader);
	await guide.getByRole("heading", { name: "Help", exact: true }).waitFor();
	await guide.waitForFunction(() => matchMedia("(display-mode: standalone)").matches);
	await guide.evaluate(() => document.fonts.ready);
	const launchMs = Math.round(performance.now() - started);
	const guideSession = await context.newCDPSession(guide);
	const heap = await guideSession.send("Runtime.getHeapUsage");
	console.log(JSON.stringify({ installMs, installBodyBytes, manifestResourceBytes: storedBytes, launchMs, guideHeapKiB: Math.round(heap.usedSize / 1024) }));

	const path = join(root, "work.bunix"), bytes = Buffer.from(await (await savedFile(42)).arrayBuffer());
	await writeFile(path, bytes);
	await guide.getByRole("link", { name: "Save a copy and move to another PC", exact: true }).first().click();
	await guide.getByRole("link", { name: "open the welcome page", exact: true }).click();
	const [chooser] = await Promise.all([
		guide.waitForEvent("filechooser"),
		guide.getByRole("button", { name: "Open a saved copy (.bunix file)", exact: true }).click(),
	]);
	await chooser.setFiles(path);
	await cancelFile(guide, "installed-manual-file.png");
	assert.deepEqual(await readFile(path), bytes);
	console.log("Opened work.bunix from standalone Help. Cancel kept the file and the empty library.");
	if (process.platform === "win32") {
		await openWindowsFile(join(root, "profile"), path);
	} else {
		const launch = await session.send("PWA.launchFilesInApp", { manifestId, files: [path] });
		assert.equal(launch.targetIds.length, 1);
	}
	const file = await opened(fileAction);
	await cancelFile(file, "installed-file.png");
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
} catch (error) {
	for (const page of context?.pages() ?? []) {
		const state = await page.evaluate(() => ({
			path: location.pathname, standalone: matchMedia("(display-mode: standalone)").matches,
			title: document.title,
		})).catch(() => null);
		if (state) console.log("Window at failure", state);
	}
	throw error;
} finally {
	try { if (installed) await session.send("PWA.uninstall", { manifestId }); }
	finally {
		await context?.close();
		await new Promise(done => server.close(done));
		await rm(root, { recursive: true, force: true, maxRetries: 3 });
	}
}

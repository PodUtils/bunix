// SPDX-License-Identifier: 0BSD
// Run from the repository on Windows with Node 24 and Edge.
// Use a new profile and a disposable folder for the permission question.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Chrome } from "../chrome.ts";
import { drop } from "./user-dir.ts";

if (process.platform !== "win32") throw new Error("This test needs Edge on Windows.");
const exe = process.env.CHROME ?? [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]
	.filter((x): x is string => !!x)
	.map((root) => join(root, "Microsoft", "Edge", "Application", "msedge.exe"))
	.find((x) => existsSync(x));
if (!exe) throw new Error("Set CHROME to the Edge executable.");
process.env.NODE_PATH_DIR ??= resolve(import.meta.dirname, "../../../node_modules");

const root = mkdtempSync(join(tmpdir(), "bunix-folder-")), drive = join(root, "Work"), profile = join(root, "Profile");
mkdirSync(drive);
const name = "round-trip.txt", path = join(drive, name);
writeFileSync(path, "Windows first", "utf8");
const server = createServer((_req, res) => {
	res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
	res.end(`<!doctype html><title>Folder permission test</title>
<button id="allow">Allow access to the test folder</button>
<p>This test writes one file in a temporary folder.</p>
<script>
document.getElementById("allow").onclick = async () => {
	try { window.answer = await window.folder.requestPermission({mode: "readwrite"}); }
	catch (e) { window.answer = e.name; }
};
async function handle(save) {
	const db = await new Promise((ok, no) => {
		const r = indexedDB.open("folder-test", 1);
		r.onupgradeneeded = () => r.result.createObjectStore("handles");
		r.onsuccess = () => ok(r.result);
		r.onerror = () => no(r.error);
	});
	try {
		const tx = db.transaction("handles", save ? "readwrite" : "readonly");
		const store = tx.objectStore("handles");
		const r = save ? store.put(window.folder, "folder") : store.get("folder");
		await new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = () => no(tx.error); });
		if (!save) window.folder = r.result;
	} finally { db.close(); }
}
</script>`);
});
let browser: Chrome | undefined;
try {
	await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
	const address = server.address();
	assert.ok(address && typeof address === "object");
	for (const visit of [1, 2]) {
		browser = await Chrome.launch(profile, { headless: false, exe });
		const page = await browser.ctx.newPage();
		await page.goto(`http://127.0.0.1:${address.port}/`);
		if (visit === 1) {
			await drop(browser, page, drive);
			await page.evaluate("window.folder = dropped; handle(true)");
		} else {
			await page.evaluate("handle(false)");
		}
		const permission = await page.evaluate('folder.queryPermission({ mode: "readwrite" })');
		console.log(`Visit ${visit}, Edge ${browser.ctx.browser()?.version()}, permission ${permission}`);
		if (permission !== "granted") {
			console.log("Choose Allow on every visit if Edge offers it. Otherwise allow this visit.");
			await page.click("#allow");
			await page.waitForFunction("window.answer !== undefined", undefined, { timeout: 120_000 });
			assert.equal(await page.evaluate("window.answer"), "granted");
		}
		const word = visit === 1 ? "Windows first" : "Windows again";
		const before = await page.evaluate<string, string>(async (name) => {
			const dir = (window as unknown as { folder: FileSystemDirectoryHandle }).folder;
			return (await (await dir.getFileHandle(name)).getFile()).text();
		}, name);
		assert.equal(before, word);
		const after = `Browser visit ${visit}`;
		await page.evaluate(async ([name, text]) => {
			const dir = (window as unknown as { folder: FileSystemDirectoryHandle }).folder;
			const writer = await (await dir.getFileHandle(name)).createWritable();
			await writer.write(text);
			await writer.close();
		}, [name, after] as const);
		assert.equal(readFileSync(path, "utf8"), after);
		await browser.ctx.close();
		browser = undefined;
		if (visit === 1) writeFileSync(path, "Windows again", "utf8");
	}
	console.log("Both visits read the Windows edit and wrote the expected bytes.");
} finally {
	await browser?.ctx.close().catch(() => {});
	server.closeAllConnections();
	await new Promise<void>((done) => server.close(() => done()));
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

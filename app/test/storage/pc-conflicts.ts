// SPDX-License-Identifier: 0BSD
// A real native edit between the guest write and its fsync or rename.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { Chrome, need, workDir } from "../chrome.ts";
import { allow, drop } from "./user-dir.ts";

const bundle = await build({
	entryPoints: [join(import.meta.dirname, "pc-conflict-case.ts")],
	alias: { "unkernel-sdk": resolve(need("WORK"), "sdk/js") },
	bundle: true, write: false, format: "iife", globalName: "guestFolder",
});
const parent = workDir("pc-conflicts");
mkdirSync(parent, { recursive: true });
const root = mkdtempSync(join(parent, "run-")), profile = join(root, "profile"), drive = join(root, "Work");
mkdirSync(drive);
const server = createServer((req, res) => {
	if (req.url === "/guest.js") res.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle.outputFiles[0]!.contents);
	else res.writeHead(200, { "Content-Type": "text/html" }).end('<!doctype html><script src="/guest.js"></script><body style="height:600px">Folder test');
});
let browser: Chrome | undefined;
try {
	await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
	const addr = server.address();
	assert.ok(addr && typeof addr === "object");
	const origin = `http://127.0.0.1:${addr.port}`;
	allow(profile, origin, [{ path: drive, directory: true }]);
	browser = await Chrome.launch(profile);
	const page = browser.ctx.pages()[0]!;
	await page.goto(origin);
	await drop(browser, page, drive);
	const errors: string[] = [];
	for (const mode of ["rewrite", "rename", "partial"]) {
		const dir = join(drive, mode), file = join(dir, "report.txt"), previous = join(dir, "report (from this PC).txt");
		mkdirSync(dir);
		writeFileSync(file, "original", "utf8");
		writeFileSync(previous, "earlier conflict", "utf8");
		await page.evaluate(`dropped.getDirectoryHandle("${mode}").then(d => guestFolder.begin(d, "${mode}")).then(f => { window.finishSave = f; })`);
		writeFileSync(file, "Windows edit", "utf8");
		const result = await page.evaluate<string, undefined>("finishSave()");
		const files = Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n), "utf8")]));
		console.log(mode, result, files);
		try {
			assert.equal(files["report (from this PC).txt"], "earlier conflict");
			if (mode === "partial") {
				assert.equal(result, "ESTALE");
				assert.equal(files["report.txt"], "Windows edit");
			} else if (mode === "rename" && result === "EXDEV") {
				assert.equal(files["draft.txt"], "Linux version");
				assert.equal(files["report.txt"], "Windows edit");
			} else {
				assert.equal(result, "saved");
				assert.equal(files["report.txt"], "Linux version");
				assert.ok(Object.values(files).includes("Windows edit"), "the Windows edit needs its own file");
			}
		} catch (e) {
			errors.push(`${mode}: ${(e as Error).message}`);
		}
	}
	assert.deepEqual(errors, []);
} finally {
	await browser?.close();
	server.closeAllConnections();
	await new Promise<void>((done) => server.close(() => done()));
	rmSync(root, { recursive: true, force: true });
}

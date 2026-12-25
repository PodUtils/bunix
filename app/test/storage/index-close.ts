// SPDX-License-Identifier: 0BSD
// Terminate a Chromium worker immediately after it submits a native index close.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { build } from "esbuild";
import { Chrome, workDir } from "../chrome.ts";
import { allow, drop } from "./user-dir.ts";

const script = await build({
	entryPoints: [join(import.meta.dirname, "index-close-worker.ts")],
	bundle: true, format: "esm", platform: "browser", write: false, external: ["node:*"],
});
const parent = workDir("index-close");
mkdirSync(parent, { recursive: true });
const root = mkdtempSync(join(parent, "run-")), profile = join(root, "Profile"), drive = join(root, "Work");
mkdirSync(drive);
const server = createServer((req, res) => {
	res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
	res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
	if (req.url === "/worker.js") res.writeHead(200, { "Content-Type": "text/javascript" }).end(script.outputFiles[0]!.contents);
	else res.writeHead(200, { "Content-Type": "text/html" }).end('<!doctype html><body style="height:600px">Folder test');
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
	const job = (action: "write" | "interrupt" | "restore", value: number) => page.evaluate(async ([action, value]) => {
		const dir = (globalThis as unknown as { dropped: FileSystemDirectoryHandle }).dropped;
		const worker = new Worker("/worker.js", { type: "module" });
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await new Promise<number>((done, fail) => {
				timer = setTimeout(() => fail(new Error(`worker timed out during ${action}`)), 20_000);
				worker.onerror = (e) => fail(new Error(e.message));
				worker.onmessage = ({ data }) => {
					if (data.t === "error") fail(new Error(data.message));
					else if (data.t === "submitted" && action === "interrupt") {
						worker.terminate();
						done(value);
					} else if (data.t === "done" && action !== "interrupt") done(data.value);
					else fail(new Error(`unexpected worker reply ${data.t}`));
				};
				worker.postMessage({ action, value, dir });
			});
		} finally {
			clearTimeout(timer);
			worker.terminate();
		}
	}, [action, value] as const);
	await job("write", 1);
	await job("write", 2);
	let previous = await job("restore", 2);
	const rounds = 12;
	for (let i = 0; i < rounds; i++) {
		const value = 3 + i * 2;
		await job("interrupt", value);
		await job("write", value + 1);
		const seq = await job("restore", value + 1);
		assert.ok(seq > previous, `generation ${seq} followed ${previous}`);
		previous = seq;
	}
	console.log(`${rounds} submitted closes followed by worker termination. All replacement-worker saves restored their latest bytes.`);
} finally {
	await browser?.close();
	server.closeAllConnections();
	await new Promise<void>((done) => server.close(() => done()));
	rmSync(root, { recursive: true, force: true });
}

// SPDX-License-Identifier: 0BSD
// Count timer callbacks in the shipped network worker and its reports to a quiet page.
// CHROME=/path/to/chrome SDK=/path/to/unkernel node net/bench/idle.ts
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, "../..");
const sdk = path.resolve(process.env.SDK ?? path.join(root, "app/.work/sdk"));
const instrument = `
let callbacks = 0;
const watchers = new Set();
const add = self.addEventListener.bind(self), remove = self.removeEventListener.bind(self);
self.addEventListener = (event, fn, ...args) => {
	if (event === "online") watchers.add(fn);
	add(event, fn, ...args);
};
self.removeEventListener = (event, fn, ...args) => {
	if (event === "online") watchers.delete(fn);
	remove(event, fn, ...args);
};
for (const name of ["setTimeout", "setInterval"]) {
	const start = self[name].bind(self);
	self[name] = (fn, delay, ...args) => start((...a) => { callbacks++; fn(...a); }, delay, ...args);
}
self.addEventListener("message", (e) => {
	if (e.data.t !== "sample") return;
	e.stopImmediatePropagation();
	self.postMessage({ t: "sample", callbacks, watchers: watchers.size });
});`;
const bundle = await build({
	entryPoints: [path.join(root, "app/src/net-worker.ts")], bundle: true, write: false,
	format: "esm", platform: "browser", alias: { "unkernel-sdk": path.join(sdk, "js") },
});
const worker = instrument + "\n" + bundle.outputFiles[0]!.text;
const server = http.createServer((req, res) => {
	if (req.url === "/worker.js") res.writeHead(200, { "content-type": "text/javascript" }).end(worker);
	else res.writeHead(200, { "content-type": "text/html" }).end("<title>Network measurement</title>");
}).listen(0, "127.0.0.1");
await once(server, "listening");
try {
	const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	try {
		const page = await browser.newPage();
		await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
		const measurement = await page.evaluate(async () => {
			const w = new Worker("/worker.js", { type: "module" });
			let reports = 0;
			const ready = new Promise<void>((resolve, reject) => {
				w.onerror = (e) => reject(new Error(e.message));
				w.onmessage = ({ data }) => {
					if (data.t === "net") { reports++; resolve(); }
				};
			});
			const sample = () => new Promise<{ callbacks: number; watchers: number }>((resolve) => {
				const read = ({ data }: MessageEvent) => {
					if (data.t !== "sample") return;
					w.removeEventListener("message", read);
					resolve(data);
				};
				w.addEventListener("message", read);
				w.postMessage({ t: "sample" });
			});
			const limit = setTimeout(() => w.dispatchEvent(new ErrorEvent("error", { message: "no initial worker report" })), 5000);
			try {
				w.postMessage({ t: "road", relay: ["ws://127.0.0.1:1/"], file: null, mirrors: {} });
				w.postMessage({ t: "open", mac: "52:54:00:12:34:56", wisp: "" });
				await ready;
				const before = await sample(), first = reports;
				await new Promise((r) => setTimeout(r, 3200));
				const after = await sample(), pageReports = reports - first;
				for (let i = 0; i < 4; i++) w.postMessage({ t: "road", relay: ["ws://127.0.0.1:1/"], file: null, mirrors: {} });
				const changed = await sample();
				return { workerTimers: after.callbacks - before.callbacks, pageReports, observedMs: 3200, wakeListeners: changed.watchers };
			} finally {
				clearTimeout(limit);
				w.terminate();
			}
		});
		console.log(JSON.stringify(measurement));
		assert.equal(measurement.wakeListeners, 1);
		assert.equal(measurement.workerTimers, 0);
		assert.equal(measurement.pageReports, 0);
	} finally { await browser.close(); }
} finally { server.close(); }

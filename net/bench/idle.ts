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
			let refused: (() => void) | undefined;
			const ready = new Promise<void>((resolve, reject) => {
				w.onerror = (e) => reject(new Error(e.message));
				w.onmessage = ({ data }) => {
					if (data.t === "net") {
						reports++;
						resolve();
						if (data.refused?.port === 8080) refused?.();
					}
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
				// A saved machine starts with "open". A compaction only replaces the port.
				const attach = () => {
					const c = new MessageChannel();
					w.postMessage({ t: "guest", port: c.port2 }, [c.port2]);
					return c.port1;
				};
				const syn = (sourcePort: number) => {
					const f = new Uint8Array(54), v = new DataView(f.buffer);
					f.set([0x52, 0x54, 0x00, 0x12, 0x34, 0x56], 6);
					v.setUint16(12, 0x0800);
					f[14] = 0x45;
					v.setUint16(16, 40);
					f[22] = 64;
					f[23] = 6;
					f.set([10, 0, 2, 15, 192, 0, 2, 19], 26);
					v.setUint16(34, sourcePort);
					v.setUint16(36, 8080);
					f[46] = 0x50;
					f[47] = 2;
					v.setUint16(48, 32768);
					return f;
				};
				w.postMessage({ t: "road", relay: [], file: null, mirrors: {} });
				// Start the relay-free Linux before checking its refusal.
				w.postMessage({ t: "open", mac: "52:54:00:12:34:56", wisp: "" });
				const old = attach();
				const notice = new Promise<void>((resolve) => { refused = resolve; });
				// Its reply is held for the old guest while that guest is paused.
				old.postMessage({ t: "frames", f: [syn(17001)] });
				await notice;
				w.postMessage({ t: "open", mac: "52:54:00:12:34:56", wisp: "" });
				const next = attach(), ports: number[] = [];
				const reply = new Promise<void>((resolve) => {
					next.onmessage = ({ data }) => {
						for (const frame of data.f ?? []) {
							const f = frame as Uint8Array;
							if (f[23] === 6) ports.push(new DataView(f.buffer, f.byteOffset).getUint16(36));
						}
						if (ports.includes(17002)) resolve();
					};
				});
				next.postMessage({ t: "resume" });
				next.postMessage({ t: "frames", f: [syn(17002)] });
				await reply;
				// The same paused machine keeps the reply across a kernel-port replacement.
				const pause = () => new Promise<void>((resolve) => {
					next.onmessage = ({ data }) => { if (data.t === "paused") resolve(); };
					next.postMessage({ t: "pause" });
				});
				await pause();
				next.postMessage({ t: "frames", f: [syn(17003)] });
				await pause();
				const compact = attach();
				const kept = new Promise<number[]>((resolve) => {
					compact.onmessage = ({ data }) => {
						if (data.t === "frames") resolve(data.f.map((f: Uint8Array) => new DataView(f.buffer, f.byteOffset).getUint16(36)));
					};
				});
				compact.postMessage({ t: "resume" });
				const compactedPorts = await kept;
				old.close();
				next.close();
				compact.close();
				await new Promise((r) => setTimeout(r, 650));
				const settled = await sample(), reportsAtRest = reports;
				await new Promise((r) => setTimeout(r, 3200));
				const atRest = await sample();
				return { workerTimers: after.callbacks - before.callbacks, pageReports, observedMs: 3200,
					workerTimersAfterUse: atRest.callbacks - settled.callbacks, pageReportsAfterUse: reports - reportsAtRest,
					wakeListeners: changed.watchers, restoredPorts: ports, compactedPorts };
			} finally {
				clearTimeout(limit);
				w.terminate();
			}
		});
		console.log(JSON.stringify(measurement));
		assert.equal(measurement.wakeListeners, 1);
		assert.equal(measurement.workerTimers, 0);
		assert.equal(measurement.pageReports, 0);
		assert.equal(measurement.workerTimersAfterUse, 0);
		assert.equal(measurement.pageReportsAfterUse, 0);
		assert.deepEqual(measurement.restoredPorts, [17002]);
		assert.deepEqual(measurement.compactedPorts, [17003]);
	} finally { await browser.close(); }
} finally { server.close(); }

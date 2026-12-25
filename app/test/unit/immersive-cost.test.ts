// SPDX-License-Identifier: 0BSD
// IMMERSIVE_COST=1 node --test app/test/unit/immersive-cost.test.ts
// Compare the same page bundle with and without the full screen controller.
// Measure registration in a fresh page. This does not measure Linux boot.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import type { BuildOptions } from "esbuild";

test("measure the page cost of the full screen controls", { skip: process.env.IMMERSIVE_COST !== "1" }, async () => {
	const require = createRequire(import.meta.url), modules = resolve(process.env.NODE_PATH_DIR ?? "node_modules");
	const { build } = require(join(modules, "esbuild")) as typeof import("esbuild");
	const { chromium } = require(join(modules, "playwright-core")) as typeof import("playwright-core");
	const options = {
		entryPoints: ["app/src/main.ts"], bundle: true, minify: true, platform: "browser", write: false,
		format: "esm", legalComments: "eof", target: "chrome137", alias: { "unkernel-sdk": resolve("app/.work/sdk/js") },
	} satisfies BuildOptions;
	const on = (await build(options)).outputFiles[0]!.contents;
	const off = (await build({ ...options, plugins: [{ name: "size-without-full-screen", setup(b) {
		b.onResolve({ filter: /^\.\/immersive\.ts$/ }, () => ({ path: "immersive", namespace: "size" }));
		b.onLoad({ filter: /.*/, namespace: "size" }, () => ({ contents: "export class Immersive { on=false; allKeys=false; view(){} settings(){} async toggle(){} }" }));
	} }] })).outputFiles[0]!.contents;
	console.log(`Bundle difference: ${on.length - off.length} bytes, ${gzipSync(on).length - gzipSync(off).length} bytes with gzip.`);

	const js = (await build({ bundle: true, minify: true, write: false, stdin: { resolveDir: process.cwd(), contents: `
		import { Immersive } from "./app/src/immersive.ts";
		window.register = enabled => {
			const before = performance.now();
			if (enabled) window.mode = new Immersive({});
			return performance.now() - before;
		};
	` } })).outputFiles[0]!.text;
	const browser = await chromium.launch({ executablePath: process.env.CHROME });
	try {
		console.log(`Browser ${browser.version()}, ${process.platform}/${process.arch}. Twelve fresh pages per condition.`);
		const samples = { on: { bytes: [] as number[], ms: [] as number[] }, off: { bytes: [] as number[], ms: [] as number[] } };
		const median = (a: number[]) => {
			const sorted = a.toSorted((l, r) => l - r);
			return (sorted[5]! + sorted[6]!) / 2;
		};
		for (let round = 0; round < 12; round++) for (const enabled of round % 2 ? [true, false] : [false, true]) {
			const p = await browser.newPage(), cdp = await p.context().newCDPSession(p);
			const heap = async () => {
				await cdp.send("HeapProfiler.collectGarbage");
				return (await cdp.send("Runtime.getHeapUsage")).usedSize;
			};
			try {
				await p.route("http://localhost/test", r => r.fulfill({ contentType: "text/html", headers: {
					"Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp",
				}, body: '<button id="m-full">Full screen</button>' }));
				await p.goto("http://localhost/test");
				await p.addScriptTag({ content: js });
				const before = await heap(), ms = await p.evaluate<number>(`register(${enabled})`);
				const sample = samples[enabled ? "on" : "off"];
				sample.bytes.push(await heap() - before);
				sample.ms.push(ms);
				assert.equal(await p.evaluate("typeof document.querySelector('button').onclick === 'function'"), enabled);
			} finally {
				await p.context().close();
			}
		}
		for (const [state, {bytes, ms}] of Object.entries(samples)) console.log(`${state} registration: median ${median(bytes)} JS heap bytes and ${median(ms).toFixed(3)} ms. Heap range ${Math.min(...bytes)}..${Math.max(...bytes)}.`);
		console.log(`Difference of registration medians: ${median(samples.on.bytes) - median(samples.off.bytes)} JS heap bytes, ${(median(samples.on.ms) - median(samples.off.ms)).toFixed(3)} ms.`);
	} finally {
		await browser.close();
	}
});

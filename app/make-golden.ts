// SPDX-License-Identifier: 0BSD
// Start the machine of the site once in a real browser, remove its identity
// (web/image, `web-snapshot golden`), save it, and put its memory and its
// disk into one file. build.sh calls this.

import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, gzipSync } from "node:zlib";
import type { GoldenHead } from "./src/golden.ts";
import type { Site } from "./src/site.ts";
import { listen, siteServer } from "./serve.ts";
import { Chrome, need } from "./test/chrome.ts";

const work = need("WORK"), out = need("OUT"), dir = join(work, "golden");
process.env.TEST_WORK ??= work;
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const server = siteServer(out, {
	first(req, res, path) {
		if (path === "/tools/golden-worker.js") {
			res.writeHead(200, { "content-type": "text/javascript", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin" });
			res.end(readFileSync(join(work, "tools/golden-worker.js")));
			return true;
		}
		const m = /^\/put\/(disk|memory|head)$/.exec(path);
		if (!m || req.method !== "POST") return false;
		const parts: Buffer[] = [];
		req.on("data", (b: Buffer) => parts.push(b)).on("end", () => {
			appendFileSync(join(dir, m[1]!), Buffer.concat(parts));
			res.writeHead(200).end();
		});
		return true;
	},
});
const url = `http://localhost:${await listen(server)}/`;
const site = JSON.parse(readFileSync(join(out, "site.json"), "utf8")) as Site;
const profile = join(work, "golden-profile");
rmSync(profile, { recursive: true, force: true });
const b = await Chrome.launch(profile);
try {
	const p = b.ctx.pages()[0]!;
	await p.addInitScript("globalThis.bunixTest = { session: { cold: true }, machine: { policy: false } }");
	await p.goto(url);
	await p.waitForFunction("document.body.dataset.view === 'front'", null, { timeout: 30_000 });
	await p.click("#start");
	await p.waitForFunction("bunix.session && ['running', 'failed'].includes(bunix.session.state)", null, { timeout: 120_000 });
	const run = async (script: string) => {
		const r = await p.evaluate((s) => (globalThis as never as { bunix: { session: { machine: { ready: Promise<void>; exec(s: string): Promise<{ stdout: string; stderr: string; exitCode: number }> } } } }).bunix.session.machine.ready
			.then(() => (globalThis as never as { bunix: { session: { machine: { exec(s: string): Promise<{ stdout: string; stderr: string; exitCode: number }> } } } }).bunix.session.machine.exec(s)), script);
		if (r.exitCode !== 0) throw new Error(`exit ${r.exitCode}: ${script}\n${r.stdout}${r.stderr}`);
		return r.stdout.trim();
	};
	const state = await run("systemctl is-system-running --wait || systemctl --failed --no-legend");
	if (state !== "running") throw new Error(`the system is not running: ${state}`);
	// All blocks that a boot freed go back to the disk's log before the copy.
	await run("sync; fstrim /data || true");
	console.log("make-golden: the system runs; removing its identity");
	// A start that ends before the copy has its new identity is a cold boot from this disk. The unit web-identity must then name it.
	await run("/usr/lib/podos/web-snapshot golden && rm -f /var/lib/podos/named && sync");
	await p.evaluate("bunix.session.machine.suspend().then(() => bunix.session.end())");
	const ok = await p.evaluate(async (base) => {
		const codec = await (await fetch(new URL("codec.wasm", base))).arrayBuffer();
		const w = new Worker("/tools/golden-worker.js", { type: "module" });
		return new Promise<string>((resolve) => {
			w.onmessage = (e) => resolve(e.data as string);
			w.onerror = (e) => resolve(e.message);
			w.postMessage({ codec, to: `${location.origin}/put` });
		});
	}, `${url}p/${site.build}/`);
	if (ok !== "ok") throw new Error(ok);
} catch (e) {
	console.error(b.console.slice(-20).join("\n"));
	throw e;
} finally {
	await b.close();
	server.closeAllConnections();
	server.close();
}

const head = JSON.parse(readFileSync(join(dir, "head"), "utf8")) as GoldenHead;
if (statSync(join(dir, "disk")).size !== head.disk.bytes) throw new Error("the disk is not complete");
const raw = readFileSync(join(dir, "memory")), t0 = performance.now();
const packed = gzipSync(raw, { level: constants.Z_BEST_COMPRESSION });
const json = Buffer.from(JSON.stringify(head)), first = Buffer.alloc(12);
first.write("BXGOLD2\n", "latin1");
first.writeUInt32LE(json.length, 8);
writeFileSync(join(dir, "golden.bin"), Buffer.concat([first, json, readFileSync(join(dir, "disk")), packed]));
writeFileSync(join(dir, "golden.json"), JSON.stringify({ kernelId: head.meta.kernelId, image: site.image.sha256, memoryMiB: site.memoryMiB, disk: head.disk.bytes }));
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
console.log(`make-golden: memory ${mb(raw.length)} (${head.memory.pages} pages, ${mb(packed.length)} packed in ${Math.round((performance.now() - t0) / 1000)} s), disk ${mb(head.disk.bytes)}`);

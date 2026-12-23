// SPDX-License-Identifier: 0BSD
// The file system over a folder of the PC (src/pc-fs.ts), in a real browser
// with a real folder and without Linux: random calls against a model, and
// what the PC then has. SEEDS and STEPS make it longer, FIRST is
// the first seed.
//
//   node app/test/storage/pc-fs.ts

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Chrome, need, workDir } from "../chrome.ts";
import { allow, drop } from "./user-dir.ts";

const dir = workDir(`pc-fs-${process.pid}`), folder = join(dir, "picked"), seeds = Number(process.env.SEEDS ?? 12), steps = Number(process.env.STEPS ?? 250), first = Number(process.env.FIRST ?? 1);
let failed = 0;
rmSync(dir, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
const script = readFileSync(join(need("WORK"), "tools/pcfs-worker.js"));
const server = createServer((q, r) => r.setHeader("content-type", q.url === "/w.js" ? "text/javascript" : "text/html").end(q.url === "/w.js" ? script : "<body style='height:600px'>drop"));
await new Promise<void>((r) => server.listen(0, r));
const origin = `http://localhost:${(server.address() as { port: number }).port}`;
allow(join(dir, "profile"), origin, [{ path: folder, directory: true }]);
const b = await Chrome.launch(join(dir, "profile"));
try {
	const p = b.ctx.pages()[0]!;
	await p.goto(`${origin}/`);
	await drop(b, p, folder);
	assert.equal(await p.evaluate("dropped.queryPermission({ mode: 'readwrite' })"), "granted");
	/** Run one job of pcfs-worker.ts in a folder of its own. */
	const job = async <T>(o: { name?: string; seed?: number; steps?: number }, at: string): Promise<T> => {
		const x = await p.evaluate(async ([o, at]) => {
			const { dropped } = globalThis as never as { dropped: FileSystemDirectoryHandle };
			const root = await dropped.getDirectoryHandle(at, { create: true }), own = await (await navigator.storage.getDirectory()).getDirectoryHandle(at, { create: true });
			const w = new Worker("/w.js", { type: "module" });
			try {
				return await new Promise<{ ok?: unknown; error?: string }>((r) => {
					w.onmessage = (e) => r(e.data);
					w.onerror = (e) => r({ error: e.message });
					w.postMessage({ root, own, ...o });
				});
			} finally {
				w.terminate();
			}
		}, [o, at] as const);
		if (x.error) throw new Error(x.error);
		return x.ok as T;
	};
	for (const [i, name] of (await job<string[]>({ name: "?" }, "names")).entries()) {
		const t0 = Date.now();
		await job({ name }, `case${i}`).then(() => console.log(`ok: ${name} (${Date.now() - t0} ms)`), (e) => { failed++; console.log(`FAILED: ${name}: ${(e as Error).message}`); });
	}
	const total: Record<string, number> = {}, t0 = Date.now();
	for (let seed = first; seed < first + seeds; seed++) {
		const { calls } = await job<{ calls: Record<string, number> }>({ seed, steps }, `s${seed}`).catch((e) => { throw new Error(`seed ${seed}: ${(e as Error).message}`); });
		for (const [k, n] of Object.entries(calls)) total[k] = (total[k] ?? 0) + n;
	}
	console.log(`ok: ${seeds} seeds, ${steps} calls each, ${Date.now() - t0} ms: ${JSON.stringify(total)}`);
	process.exitCode = failed ? 1 : 0;
} finally {
	await b.close();
	server.close();
	rmSync(dir, { recursive: true, force: true });
}

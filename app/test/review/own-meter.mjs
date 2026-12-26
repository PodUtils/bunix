// SPDX-License-Identifier: 0BSD
import { createHash } from "node:crypto";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { main } from "../case.ts";

// This function runs in the test worker beside the production import hook.
async function run({ data: { pieces, total, digest } }) {
	const place = crypto.randomUUID();
	try {
		const stdout = new ReadableStream({
			start(c) { c.enqueue(new TextEncoder().encode(`${total}\n`)); },
			async pull(c) {
				// The page limits progress to ten reports per second.
				await new Promise(r => setTimeout(r, 150));
				c.enqueue(new Uint8Array(total / pieces).fill(97));
				this.sent = (this.sent ?? 0) + 1;
				if (this.sent === pieces) c.close();
			},
		});
		const result = { ok: true, arch: "arm64", id: "alpine", title: "Alpine", version: "3", layers: [{ bytes: total, sha256: digest }] };
		const p = {
			stdin: new WritableStream(), stdout, stderr: new Blob([JSON.stringify(result) + "\n"]).stream(),
			exitCode: 0, ended: Promise.resolve(),
		};
		const vm = { kernel: { spawn: async () => p }, session: f => f() };
		const answer = await machineHooks().call(vm, "import", { id: 0, source: new Blob(), place, silence: 5000 });
		const bytes = (await volumeFile(place, 0)).size;
		await dropImport(place);
		postMessage({ done: true, answer, bytes });
	} catch (e) {
		postMessage({ error: String(e) });
	}
}

const worker = buildSync({
	stdin: { contents: `
		import { machineHooks } from "./app/src/disks.ts";
		import { dropImport, volumeFile } from "./app/src/import-files.ts";
		self.onmessage = ${run.toString()};
	`, resolveDir: process.cwd() },
	bundle: true, format: "esm", platform: "browser", write: false, external: ["node:*"],
	alias: { "unkernel-sdk": join(process.env.WORK, "sdk/js") },
}).outputFiles[0].contents;

await main({
	meter: { options: { first(_req, res, path) {
		if (path !== "/review-meter.js") return false;
		res.writeHead(200, { "Content-Type": "text/javascript", "Cross-Origin-Embedder-Policy": "require-corp" }).end(worker);
		return true;
	} }, async run(x) {
		const tab = await x.tab(), total = 32768;
		await tab.waitView("setup");
		const digest = createHash("sha256").update(Buffer.alloc(total, 97)).digest("hex");
		for (const pieces of [1, 4]) {
			const got = await tab.p.evaluate(order => new Promise((resolve, reject) => {
				const w = new Worker("/review-meter.js", { type: "module" }), notices = [];
				w.onerror = e => { w.terminate(); reject(new Error(e.message)); };
				w.onmessage = ({ data }) => {
					if (data.t === "note") {
						if (data.note.bytes !== undefined) notices.push(data.note.bytes);
						return;
					}
					w.terminate();
					if (data.error) reject(new Error(data.error));
					else resolve({ ...data, notices });
				};
				w.postMessage(order);
			}), { pieces, total, digest });
			x.eq(got.answer.volumes, [{ bytes: total, sha256: digest }], "identity of the stored volume");
			x.eq(got.bytes, total, "size on the browser disk");
			x.note(`Pieces ${pieces}, stored ${total} bytes, progress ${got.notices.join(", ")}.`);
			x.ok(got.notices.length > 0, "the page received progress");
			x.ok(got.notices.every(b => b <= got.bytes), "reported volume bytes stay within the size on the disk");
		}
	} },
});

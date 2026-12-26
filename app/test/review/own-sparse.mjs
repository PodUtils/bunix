// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { BLOCK } from "../../../disk/src/format.ts";
import { main } from "../case.ts";

const fixture = buildSync({
	stdin: { contents: `
		import { openDisk } from "./disk/src/home.ts";
		import { diskHome } from "./disk/src/place.ts";
		import { BLOCK } from "./disk/src/format.ts";
		import { baseText } from "./app/src/machines.ts";
		onmessage = async ({ data: { machine, base, size, blocks } }) => {
			const home = await diskHome({ machine }, { create: true, flushWorker: false });
			const { disk } = await openDisk(home, { machine, size, create: true, identity: baseText(base) });
			for (const block of blocks) await disk.write(block * BLOCK, [new Uint8Array(BLOCK).fill(1 + block % 251)]);
			await disk.stop();
			postMessage("ready");
		};
	`, resolveDir: process.cwd() }, bundle: true, platform: "browser", format: "esm", write: false,
}).outputFiles[0].contents;
const options = { first(_req, res, path) {
	if (path !== "/make-test-disk.js") return false;
	res.writeHead(200, { "Content-Type": "text/javascript", "Cross-Origin-Embedder-Policy": "require-corp" }).end(fixture);
	return true;
} };

async function check(x, blocks) {
	const tab = await x.tab();
	await tab.waitView("setup");
	const size = Math.max(515, (blocks.at(-1) ?? 0) + 1) * BLOCK;
	await tab.p.evaluate(async ({ size, blocks }) => {
		const machine = "b".repeat(32), base = { image: "c".repeat(64), layers: [] };
		async function call(url, message) {
			const w = new Worker(url, { type: "module" });
			try {
				await new Promise((resolve, reject) => {
					w.onerror = e => reject(new Error(e.message));
					w.onmessage = ({ data }) => {
						if (data.t === "error") reject(new Error(data.error.detail));
						else if (data.t !== "progress") resolve();
					};
					w.postMessage(message);
				});
			} finally { w.terminate(); }
		}
		await call("/make-test-disk.js", { machine, base, size, blocks });
		const root = await navigator.storage.getDirectory();
		const to = await root.getFileHandle("copy.tar", { create: true });
		await call(new URL("files-worker.js", bunix.base), { t: "save-own-data", machine, base, to });
		const a = document.createElement("a");
		a.href = URL.createObjectURL(await to.getFile());
		a.download = "copy.tar";
		a.textContent = "Download test archive";
		document.body.append(a);
	}, { size, blocks });
	const [file] = await Promise.all([tab.p.waitForEvent("download"), tab.p.getByText("Download test archive").click()]);
	const archive = join(x.dir, "copy.tar");
	await file.saveAs(archive);
	execFileSync("tar", ["-xf", archive, "-C", x.dir, "data.img"], { timeout: 30_000 });
	const expected = Buffer.alloc(size);
	for (const block of blocks) expected.fill(1 + block % 251, block * BLOCK, (block + 1) * BLOCK);
	assert.ok(readFileSync(join(x.dir, "data.img")).equals(expected), "the extracted disk must match every byte");
	const bytes = statSync(archive).size;
	x.note(`Extracted ${size} bytes. Stored ${blocks.length} data blocks in a ${bytes}-byte tar.`);
	// Includes both headers, the sparse map and the end of the tar.
	x.ok(bytes <= blocks.length * BLOCK + 3072 + Math.ceil(blocks.length * 25 / 512) * 512, "holes must take no data blocks in the archive");
}

await main({
	sparse: { options, run: x => check(x, [2, 6, 15, 16, 17, 32, 96, 321, 514]) },
	empty: { options, run: x => check(x, []) },
	dense: { options, run: x => check(x, Array.from({ length: 515 }, (_, i) => i)) },
	fragmented: { options, run: x => check(x, Array.from({ length: 1600 }, (_, i) => 2 * i)) },
});

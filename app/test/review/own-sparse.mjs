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
	if (path === "/track-export.js") {
		res.writeHead(200, { "Content-Type": "text/javascript", "Cross-Origin-Embedder-Policy": "require-corp" }).end(`
			const stream = File.prototype.stream;
			let oldBytes = 0;
			File.prototype.stream = function() {
				if (this.name === "inactive-data") oldBytes += this.size;
				return stream.call(this);
			};
			const send = self.postMessage.bind(self);
			self.postMessage = m => send({ ...m, oldBytes });
			await import(new URLSearchParams(location.search).get("worker"));
			send({ t: "ready" });
		`);
		return true;
	}
	if (path !== "/make-test-disk.js") return false;
	res.writeHead(200, { "Content-Type": "text/javascript", "Cross-Origin-Embedder-Policy": "require-corp" }).end(fixture);
	return true;
} };

async function check(x, blocks, inactive = false) {
	const tab = await x.tab();
	await tab.waitView("setup");
	const size = Math.max(515, (blocks.at(-1) ?? 0) + 1) * BLOCK;
	await tab.p.evaluate(async ({ size, blocks, inactive }) => {
		const machine = "b".repeat(32), base = { image: "c".repeat(64), layers: [] };
		async function call(url, message, waitForReady = false) {
			const w = new Worker(url, { type: "module" });
			try {
				return await new Promise((resolve, reject) => {
					w.onerror = e => reject(new Error(e.message));
					w.onmessage = ({ data }) => {
						if (data.t === "ready") w.postMessage(message);
						else if (data.t === "error") reject(new Error(data.error.detail));
						else if (data.t !== "progress") resolve(data);
					};
					if (!waitForReady) w.postMessage(message);
				});
			} finally { w.terminate(); }
		}
		await call("/make-test-disk.js", { machine, base, size, blocks });
		const root = await navigator.storage.getDirectory();
		const to = await root.getFileHandle("copy.tar", { create: true });
		const worker = new URL("files-worker.js", bunix.base).href;
		let marker;
		if (inactive) {
			const bucket = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
			let dir = await bucket.getDirectoryHandle("machines-2");
			for (const name of [machine, "disks", "main"]) dir = await dir.getDirectoryHandle(name);
			const old = await dir.getDirectoryHandle("e".repeat(32), { create: true });
			marker = await old.getFileHandle("inactive-data", { create: true });
			const stream = await marker.createWritable();
			await stream.truncate(8 * 1024 * 1024);
			await stream.close();
		}
		const url = inactive ? "/track-export.js?worker=" + encodeURIComponent(worker) : worker;
		const result = await call(url, { t: "save-own-data", machine, base, to }, inactive);
		if (inactive && result.oldBytes !== 0) throw new Error("Read " + result.oldBytes + " bytes from the inactive disk");
		if (marker && (await marker.getFile()).size !== 8 * 1024 * 1024) throw new Error("The inactive disk changed");
		const a = document.createElement("a");
		a.href = URL.createObjectURL(await to.getFile());
		a.download = "copy.tar";
		a.textContent = "Download test archive";
		document.body.append(a);
	}, { size, blocks, inactive });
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
	inactive: { options, run: x => check(x, [0, 18, 514], true) },
	sparse: { options, run: x => check(x, [2, 6, 15, 16, 17, 32, 96, 321, 514]) },
	empty: { options, run: x => check(x, []) },
	dense: { options, run: x => check(x, Array.from({ length: 515 }, (_, i) => i)) },
	fragmented: { options, run: x => check(x, Array.from({ length: 1600 }, (_, i) => 2 * i)) },
});

// SPDX-License-Identifier: 0BSD
import { createHash } from "node:crypto";
import { buildSync } from "esbuild";
import { forge, places } from "../forge.ts";
import { main } from "../case.ts";
import { describe } from "../../src/image-hash.ts";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const disk = Buffer.from("old disk in the saved copy");
const data = [Buffer.alloc(9216, 48), Buffer.alloc(12288, 71)];
const base = await Promise.all(data.map(async (b, i) => ({
	...await describe(new Blob([b])), role: i ? "layer" : "image", need: "offline", own: true, files: [],
})));
const id = "a".repeat(32);
function copy(volumes) {
	const body = [disk, ...volumes], about = {
		image: digest(volumes[0]), layers: [digest(volumes[1])], system: "debian",
		release: "1".repeat(64), saved: 2, machine: { id, created: 1, memoryMiB: null },
	};
	const sections = places(body).map((s, i) => ({ ...s, kind: ["disk", "image", "layer"][i] }));
	return Array.from(forge({ head: { about, sections }, body, refuse: 1 }));
}

// A stale local write can pass the store checksum but differ from the private release.
const staleWorker = buildSync({
	stdin: { contents: `
		import { ChunkStore } from "./mem/src/chunkstore.ts";
		import { Codec } from "./mem/src/codec.ts";
		import { opfsDir } from "./mem/src/files.ts";
		import { listName } from "./mem/src/image.ts";
		import { BUCKET, placeOf } from "./app/src/content.ts";
		import { base64Bytes } from "./app/src/release.ts";
		onmessage = async ({ data: { part, codec, mode } }) => {
			const c = new Codec(codec);
			const s = await ChunkStore.open(await opfsDir(placeOf(part), BUCKET), c, { by: listName(c, base64Bytes(part.chunks)) });
			try {
				if (mode === "hold") {
					if (!s.writes) throw new Error("the fixture needs the writer lock");
					await new Promise(resolve => { onmessage = resolve; postMessage("held"); });
				} else if (mode === "read") {
					postMessage(s.complete);
					return;
				} else {
					s.forget(0);
					if (mode === "stale") {
						c.raw.fill(36, 0, s.length(0));
						if (!s.store(0)) throw new Error("fixture could not write the chunk");
						await s.finish(true);
					}
				}
			} finally {
				s.close();
			}
			postMessage("done");
		};`, resolveDir: process.cwd() },
	bundle: true, platform: "browser", format: "esm", write: false,
}).outputFiles[0].contents;

const options = { first(_req, res, path) {
	if (path !== "/stale-store.js") return false;
	res.writeHead(200, { "Content-Type": "text/javascript", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin" }).end(staleWorker);
	return true;
} };

await main({
	volumes: { options, async run(x) {
		const tab = await x.tab();
		await tab.waitView("setup");
		const seen = await tab.p.evaluate(async ({ id, base, whole, other, volumes }) => {
			const r = bunix.newest, runtime = r.systems[r.system].runtime;
			const codec = await bunix.content.bytes({ ...r.parts[runtime], digest: runtime }, "codec.wasm");
			const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
			const machines = await root.getDirectoryHandle("machines-2", { create: true });
			const machine = await machines.getDirectoryHandle(id, { create: true });
			const disks = await machine.getDirectoryHandle("disks", { create: true });
			const marker = await disks.getFileHandle("marker", { create: true });
			const current = "written after the backup";
			const out = await marker.createWritable();
			await out.write(current);
			await out.close();
			const issue = (t, more = {}) => new Promise((resolve, reject) => {
				const w = new Worker(new URL("files-worker.js", bunix.base), { type: "module" });
				w.onerror = e => { w.terminate(); reject(new Error(e.message)); };
				w.onmessage = ({ data }) => {
					if (data.t === "progress") return;
					w.terminate();
					if (data.t === "error") reject(Object.assign(new Error(data.error.detail), data.error));
					else resolve(data.answer);
				};
				w.postMessage({ t, base, codec, ...more });
			});
			const check = () => issue("check-own");
			const repair = bytes => issue("repair-own", { file: new Blob([Uint8Array.from(bytes)]) });
			const absent = await issue("has"), missing = await check();
			const initial = await repair(whole);
			const images = await root.getDirectoryHandle("images");
			const dir = await images.getDirectoryHandle(base[1].tree);
			const f = await dir.getFileHandle("chunks"), corrupt = await f.createWritable({ keepExistingData: true });
			await corrupt.write(Uint8Array.of(99));
			await corrupt.close();
			const damaged = await check(), wrong = await repair(other).catch(e => e.code);
			const stillDamaged = await check(), repaired = await repair(whole), healthy = await check();
			await images.removeEntry(base[1].tree, { recursive: true });
			const lost = await check(), restored = await repair(whole);
			const changeStore = (mode) => new Promise((resolve, reject) => {
				const w = new Worker("/stale-store.js", { type: "module" });
				w.onerror = e => { w.terminate(); reject(new Error(e.message)); };
				w.onmessage = ({ data }) => { w.terminate(); resolve(data); };
				w.postMessage({ part: base[1], codec, mode });
			});
			// The incomplete record survives a cut. The chunk and its entry are still intact.
			await changeStore("incomplete");
			const beforeCheck = await changeStore("read");
			const holder = new Worker("/stale-store.js", { type: "module" });
			let busy;
			try {
				await new Promise((resolve, reject) => {
					holder.onerror = e => reject(new Error(e.message));
					holder.onmessage = resolve;
					holder.postMessage({ part: base[1], codec, mode: "hold" });
				});
				busy = await check();
				await new Promise((resolve, reject) => {
					holder.onerror = e => reject(new Error(e.message));
					holder.onmessage = resolve;
					holder.postMessage("release");
				});
			} finally { holder.terminate(); }
			const incomplete = await check(), reopened = await changeStore("read");
			await changeStore("stale");
			const stale = await check(), available = await issue("has"), fixed = await repair(whole), after = await check();
			await changeStore("stale");
			const imports = await root.getDirectoryHandle("imports", { create: true });
			const place = crypto.randomUUID(), stage = await imports.getDirectoryHandle(place, { create: true });
			try {
				for (const [i, bytes] of volumes.entries()) {
					const file = await stage.getFileHandle(String(i), { create: true });
					const out = await file.createWritable();
					await out.write(Uint8Array.from(bytes));
					await out.close();
				}
				await issue("volumes", { place, volumes: base.map(p => ({ bytes: p.bytes, sha256: p.digest })) });
			} finally {
				await imports.removeEntry(place, { recursive: true });
			}
			const imported = await check();
			return { busy, beforeCheck, incomplete, reopened, absent, stale, available, imported, fixed, after, missing, initial, damaged, wrong, stillDamaged, repaired, healthy, lost, restored,
				current: await (await marker.getFile()).text() };
		}, { id, base, volumes: data.map(bytes => Array.from(bytes)), whole: copy(data), other: copy([data[0], Buffer.alloc(12288, 77)]) });
		const fault = (index, reason) => ({ index, digest: base[index].digest, reason });
		x.eq(seen, { busy: fault(1, "incomplete"), beforeCheck: false, incomplete: null, reopened: true, absent: false, stale: fault(1, "damaged"), available: false, imported: null, fixed: true, after: null, missing: fault(0, "missing"), initial: true, damaged: fault(1, "damaged"), wrong: "disk-other",
			stillDamaged: fault(1, "damaged"), repaired: true, healthy: null, lost: fault(1, "missing"), restored: true,
			current: "written after the backup" }, "only matching private volumes are repaired");
		x.note("Completed the record for a verified local volume. Detected missing and damaged private volumes. Both repair and a repeated import replaced stale bytes that passed the store checksum. Rejected another image. Kept the current disk marker.");
	} },
});

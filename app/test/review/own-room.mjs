// SPDX-License-Identifier: 0BSD
import { describe } from "../../src/image-hash.ts";
import { main } from "../case.ts";

const options = { first(_req, res, path) {
	if (path !== "/room-worker.js") return false;
	res.writeHead(200, { "Content-Type": "text/javascript", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "same-origin" }).end(`
		navigator.storage.estimate = async () => ({ usage: 0, quota: 12288 });
		await import(new URLSearchParams(location.search).get("files"));
		postMessage({ t: "ready" });
	`);
	return true;
} };

async function check(x, mode) {
	const tab = await x.tab();
	await tab.waitView("setup");
	const { tree } = await describe(new Blob([new Uint8Array(8192).fill(1)]));
	const seen = await tab.p.evaluate(async ({ mode, tree }) => {
		const repeated = mode === "repeated";
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const imports = await root.getDirectoryHandle("imports", { create: true });
		const place = crypto.randomUUID();
		const stage = await imports.getDirectoryHandle(place, { create: true });
		const volumes = [];
		for (const n of [0, 1]) {
			const handle = await stage.getFileHandle(String(n), { create: true });
			const w = await handle.createWritable();
			const bytes = new Uint8Array(repeated ? 512 : 8192).fill(repeated ? 1 : n + 1);
			volumes.push({ bytes: bytes.length, sha256: new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex() });
			await w.write(bytes);
			await w.close();
		}
		const images = await root.getDirectoryHandle("images", { create: true });
		let existing;
		if (mode === "empty" || mode === "partial") {
			existing = await images.getDirectoryHandle(tree, { create: true });
			if (mode === "partial") {
				const data = await existing.getFileHandle("chunks", { create: true });
				const out = await data.createWritable();
				await out.write(new Uint8Array(2048).fill(1));
				await out.close();
			}
		}
		const r = bunix.newest, runtime = r.systems[r.system].runtime;
		const codec = await bunix.content.bytes({ ...r.parts[runtime], digest: runtime }, "codec.wasm");
		const files = new URL("files-worker.js", bunix.base).href;
		async function keep(count) {
			const w = new Worker("/room-worker.js?files=" + encodeURIComponent(files), { type: "module" });
			try {
				return await new Promise((resolve, reject) => {
					w.onerror = e => reject(new Error(e.message));
					w.onmessage = ({ data }) => {
						if (data.t === "ready") w.postMessage({ t: "volumes", place, volumes: volumes.slice(0, count), codec });
						if (data.t === "error") resolve(data.error.code);
						if (data.t === "done") resolve("accepted");
					};
				});
			} finally {
				w.terminate();
			}
		}
		try {
			if (mode === "reuse" && await keep(1) !== "accepted") throw new Error("could not store the shared base");
			const before = new Set(await Array.fromAsync(images.keys()));
			const code = await keep(2);
			const added = (await Array.fromAsync(images.keys())).filter(n => !before.has(n)).length;
			const kept = existing ? await Array.fromAsync(existing.keys()) : [];
			let size = 0;
			if (kept.includes("chunks")) {
				const bytes = new Uint8Array(await (await (await existing.getFileHandle("chunks")).getFile()).arrayBuffer());
				if (!bytes.every(b => b === 1)) throw new Error("the partial volume changed");
				size = bytes.length;
			}
			return { code, added, kept, size };
		} finally {
			await imports.removeEntry(place, { recursive: true });
		}
	}, { mode, tree });
	const expected = { code: "disk-full", added: 0, kept: [], size: 0 };
	if (mode === "repeated") expected.code = "content-damaged";
	if (mode === "partial") Object.assign(expected, { kept: ["chunks"], size: 2048 });
	if (mode === "reuse") Object.assign(expected, { code: "accepted", added: 1 });
	x.eq(seen, expected, "free space accounts for the data already stored");
}

await main({
	room: { options, run: x => check(x, "room") },
	empty: { options, run: x => check(x, "empty") },
	reuse: { options, run: x => check(x, "reuse") },
	partial: { options, run: x => check(x, "partial") },
	repeated: { options, run: x => check(x, "repeated") },
});

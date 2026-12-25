// SPDX-License-Identifier: 0BSD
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

async function check(x, repeated) {
	const tab = await x.tab();
	await tab.waitView("setup");
	const seen = await tab.p.evaluate(async repeated => {
		const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
		const imports = await root.getDirectoryHandle("imports", { create: true });
		const place = crypto.randomUUID();
		const stage = await imports.getDirectoryHandle(place, { create: true });
		for (const n of [0, 1]) {
			const handle = await stage.getFileHandle(String(n), { create: true });
			const w = await handle.createWritable();
			await w.write(new Uint8Array(repeated ? 512 : 8192).fill(repeated ? 1 : n + 1));
			await w.close();
		}
		const images = await root.getDirectoryHandle("images", { create: true });
		const before = new Set(await Array.fromAsync(images.keys()));
		const r = bunix.newest, runtime = r.systems[r.system].runtime;
		const codec = await bunix.content.bytes({ ...r.parts[runtime], digest: runtime }, "codec.wasm");
		const files = new URL("files-worker.js", bunix.base).href;
		const w = new Worker("/room-worker.js?files=" + encodeURIComponent(files), { type: "module" });
		try {
			const code = await new Promise((resolve, reject) => {
				w.onerror = e => reject(new Error(e.message));
				w.onmessage = ({ data }) => {
					if (data.t === "ready") w.postMessage({ t: "volumes", place, count: 2, codec });
					if (data.t === "error") resolve(data.error.code);
					if (data.t === "done") resolve("accepted");
				};
			});
			const added = (await Array.fromAsync(images.keys())).filter(n => !before.has(n));
			return { code, added };
		} finally {
			w.terminate();
			await imports.removeEntry(place, { recursive: true });
		}
	}, repeated);
	x.eq(seen, { code: repeated ? "content-damaged" : "disk-full", added: [] }, "an invalid import leaves no new image stores");
}

await main({
	room: { options, run: x => check(x, false) },
	repeated: { options, run: x => check(x, true) },
});

// SPDX-License-Identifier: 0BSD
import { createHash } from "node:crypto";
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

await main({
	volumes: { async run(x) {
		const tab = await x.tab();
		await tab.waitView("setup");
		const seen = await tab.p.evaluate(async ({ id, base, whole, other }) => {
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
			const missing = await check();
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
			return { missing, initial, damaged, wrong, stillDamaged, repaired, healthy, lost, restored,
				current: await (await marker.getFile()).text() };
		}, { id, base, whole: copy(data), other: copy([data[0], Buffer.alloc(12288, 77)]) });
		const fault = (index, reason) => ({ index, digest: base[index].digest, reason });
		x.eq(seen, { missing: fault(0, "missing"), initial: true, damaged: fault(1, "damaged"), wrong: "disk-other",
			stillDamaged: fault(1, "damaged"), repaired: true, healthy: null, lost: fault(1, "missing"), restored: true,
			current: "written after the backup" }, "only matching private volumes are repaired");
		x.note("Detected missing base, damaged layer and missing layer. Rejected another image. Kept the current disk marker.");
	} },
});

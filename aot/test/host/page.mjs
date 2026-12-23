// SPDX-License-Identifier: 0BSD
// The page of the Chromium host (chromium.mjs): it runs one machine at a
// time in a worker, with its disks in OPFS, and gives the functions of a
// port as globalThis.host.
import * as sdk from "/js/web.ts";
import { bindGolden } from "/golden.mjs";
import { promptClock } from "/prompt.mjs";

const enc = new TextEncoder(), dec = new TextDecoder();
let vm = null, text = "", out = new TextDecoder(), slot = null, ended = null, clock = null;
let packMs = 0, packError = null;
const log = [];

async function diskDir(name, create = false) {
	const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("kwdisk", { create: true });
	return root.getDirectoryHandle(`${name}-v1`, { create });
}

/** A stored snapshot is a file of OPFS, so it is there after the tab is gone. */
async function snapshotFile(name, create = false) {
	return (await navigator.storage.getDirectory()).getFileHandle(`${name}.snap`, { create });
}

globalThis.host = {
	async start(o) {
		text = ""; out = new TextDecoder(); ended = null; log.length = 0;
		clock = promptClock(performance.now(), (s) => vm.write(enc.encode(s)));
		const disks = [];
		if (o.disk) disks.push({ kind: "data", template: "bundled", backend: "opfs", name: o.disk });
		if (o.packages) disks.push({ kind: "http", url: "/packages.ext4", readOnly: true });
		packMs = 0;
		packError = null;
		async function loadPacks() {
			const urls = o.packUrls ?? [];
			if (!urls.length) return [];
			const start = performance.now();
			const packs = await Promise.all(urls.map((url) => WebAssembly.compileStreaming(fetch(url))));
			packMs = performance.now() - start;
			return packs;
		}
		vm = await sdk.createKernel({
			jit: o.jit, packs: { packs: o.late ? [] : await loadPacks(), record: o.record,
				offers: (o.offers ?? []).map((offer) => ({ ...offer, url: new URL(offer.url, location.href).href })) },
			worker: true, kernel: "/unkernel.wasm", distro: { kind: "http", url: "/image.erofs", sha256: o.imageSha256 }, disks,
			memoryMiB: o.mem, cpus: o.cpus, cmdline: o.cmdline, usb: o.usb ? true : undefined,
			// No program of the tests needs a server: names resolve and the
			// lease comes from the stack of the page.
			net: o.net === false ? undefined : { kind: "net", backend: { kind: "wisp", servers: `ws://${location.host}/no-relay` } },
			consoleSize: { cols: 120, rows: 40 },
			restore: o.restore ? sdk.decodeSnapshot(new Uint8Array(await (await (await snapshotFile(o.restore)).getFile()).arrayBuffer())) : undefined,
			log: (...a) => { log.push(a.join(" ")); },
			onOutput: (b) => { const s = out.decode(b, { stream: true }); text += s; clock.see(s); },
		});
		if (o.late && o.packUrls?.length) {
			const machine = vm;
			loadPacks().then((packs) => machine.addPacks(packs)).catch((error) => { packError = String(error); });
		}
		vm.exited.then((e) => { ended = e.kind ?? "exit"; });
		return true;
	},
	async exec(cmd, args, e) {
		const r = await vm.exec(cmd, args, { user: e.user, timeout: e.timeout });
		return { code: r.exitCode, signal: r.signal, out: r.stdout, err: r.stderr };
	},
	console: () => text,
	marks: () => clock.at,
	log: () => log,
	stats: () => { if (packError) throw Error(packError); const s = vm.stats(); return { packMs, jit: s.jit, packs: s.packs, compileMs: s.compileMs }; },
	ended: () => ended,
	write: (s) => vm.write(enc.encode(s)),
	async kill() { vm.stop({ reason: "test: kill" }); await vm.exited; },
	async snapshot(name, stop) {
		const t = performance.now();
		const snap = await vm.snapshot({ stop, dropCaches: true });
		const ms = Math.round(performance.now() - t);
		const data = sdk.encodeSnapshot(snap);
		const w = await (await snapshotFile(name, true)).createWritable();
		await w.write(data);
		await w.close();
		if (stop) await vm.exited;
		return { ms, bytes: data.length };
	},
	async usbPlug() { slot = await vm.usb.attach(new sdk.FakeUsbBackend()); },
	async usbUnplug() { await vm.usb.detach(slot); },
	/** Make the disk NAME and the snapshot NAME from the golden files. */
	async installGolden(name) {
		const [bytes, packed] = await Promise.all(["disk", "snap"].map(async (x) => (await fetch(`/golden/golden.${x}.gz`)).body));
		const w = new Worker("/golden-worker.mjs", { type: "module" });
		const done = new Promise((yes, no) => { w.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : yes(data.state)); w.onerror = (e) => no(new Error(e.message)); });
		w.postMessage({ name, bytes: new Uint8Array(await new Response(bytes).arrayBuffer()) });
		const state = await done;
		w.terminate();
		const raw = new Uint8Array(await new Response(packed.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
		const f = await (await snapshotFile(name, true)).createWritable();
		await f.write(sdk.encodeSnapshot(bindGolden(sdk.decodeSnapshot(raw), state)));
		await f.close();
	},
	/** Make a disk new (the machine makes it at its start), or a copy of `from`. */
	async makeDisk(name, from) {
		const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("kwdisk", { create: true });
		await root.removeEntry(`${name}-v1`, { recursive: true }).catch(() => {});
		if (!from) return;
		const a = await diskDir(from), b = await diskDir(name, true);
		for await (const [n, h] of a.entries()) {
			const w = await (await b.getFileHandle(n, { create: true })).createWritable();
			await (await h.getFile()).stream().pipeTo(w);
		}
	},
};
globalThis.ready = true;

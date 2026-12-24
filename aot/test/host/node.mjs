// SPDX-License-Identifier: 0BSD
// The Node host of the system tests: it runs machines in worker threads
// through the SDK of the upstream checkout. The host of Chromium
// (chromium.mjs) has the same functions.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { serve } from "./server.mjs";
import { bindGolden } from "./golden.mjs";
import { promptClock } from "./prompt.mjs";

/**
 * cfg: src (upstream checkout), bundle, image (erofs file), packages, cmdline, workdir.
 */
export async function nodeHost(cfg) {
	const sdk = await import(pathToFileURL(path.resolve(cfg.src, "js/node.ts")).href);
	const bytes = readFileSync(cfg.bundle);
	const template = sdk.bundledBoot(await WebAssembly.compile(bytes)).datadisk;
	const files = cfg.packs ?? [];
	const startup = files.map((_, i) => i).filter((i) => !cfg.offers?.[i]);
	const offerFiles = Object.entries(cfg.offers ?? {}).map(([i, offer]) => [offer.url, files[i]]);
	const server = offerFiles.length ? await serve(cfg.src, Object.fromEntries(offerFiles)) : null;
	const snapshots = new Map();
	const live = new Set();
	const diskFile = (name) => path.join(cfg.workdir, `${name}.img`);

	/** Make an empty data disk NAME, or one from a kwsparse image, or a copy of the disk FROM with its generation. */
	async function makeDisk(name, from, image = template) {
		const file = diskFile(name);
		for (const f of [file, `${file}.kwsnap`]) rmSync(f, { force: true });
		if (!from) return sdk.createImageFromKwsparse(file, image);
		const { execFileSync } = await import("node:child_process");
		// The time of the file is part of the state that a snapshot checks.
		for (const x of ["", ".kwsnap"])
			if (existsSync(diskFile(from) + x)) execFileSync("cp", ["--preserve=timestamps", "--sparse=always", diskFile(from) + x, file + x]);
	}

	/**
	 * Start a machine. o: cpus, mem, append, bundle (another kernel), disk (a name, or null for none),
	 * net, usb, restore (the name of a snapshot).
	 */
	async function start(o) {
		let text = "";
		const dec = new TextDecoder();
		const log = [];
		const clock = promptClock(performance.now(), (s) => vm.write(s));
		const selected = o.packs ?? startup;
		const load = () => Promise.all(selected.map(async (i) => WebAssembly.compile(await readFile(files[i]))));
		const vm = await sdk.createKernel({
			worker: true,
			kernel: o.bundle ? readFileSync(o.bundle) : bytes,
			distro: { kind: "file", path: cfg.image, readOnly: true, sha256: cfg.imageSha256 },
			disks: [...(o.disk ? [{ kind: "file", path: diskFile(o.disk) }] : []), ...(o.packages ? [{ kind: "file", path: cfg.packages, readOnly: true }] : [])],
			jit: o.jit,
			packs: { packs: o.late ? [] : await load(), record: o.record,
				offers: (o.offers ?? []).map((offer) => ({ ...offer, url: new URL(offer.url, server.url).href })) },
			memoryMiB: o.mem ?? cfg.mem,
			cpus: o.cpus ?? cfg.cpus,
			net: o.net === false ? undefined : { kind: "net", backend: { kind: "direct" } },
			usb: o.usb ? true : undefined,
			consoleSize: { cols: 120, rows: 40 },
			cmdline: [cfg.cmdline, o.append].filter(Boolean).join(" "),
			restore: o.restore ? sdk.decodeSnapshot(snapshots.get(o.restore)) : undefined,
			log: (...a) => log.push(a.join(" ")),
			onOutput: (b) => { const s = dec.decode(b, { stream: true }); text += s; clock.see(s); },
		});
		let loadError, timer;
		const port = {
			console: async () => text,
			marks: async () => clock.at,
			log: () => log,
			stats: async () => { if (loadError) throw loadError; return vm.stats(); },
			write: async (s) => vm.write(s),
			async exec(cmd, args, e) {
				const r = await vm.exec(cmd, args, { user: e.user, timeout: e.timeout });
				return { code: r.exitCode, signal: r.signal, out: r.stdout, err: r.stderr };
			},
			exited: (ms) => Promise.race([vm.exited.then((x) => x.kind ?? "exit"), new Promise((r) => setTimeout(() => r(null), ms))]),
			/** End the machine with no word to the guest: a killed tab. */
			async kill() { vm.stop({ reason: "test: kill" }); await vm.exited; },
			async snapshot(name, s = {}) {
				const t = performance.now();
				const snap = await vm.snapshot({ stop: s.stop ?? true, dropCaches: true });
				const ms = performance.now() - t;
				const enc = sdk.encodeSnapshot(snap);
				snapshots.set(name, enc);
				if (s.stop ?? true) await vm.exited;
				return { ms: Math.round(ms), bytes: enc.length };
			},
			async usbPlug() { port.slot = await vm.usb.attach(new sdk.FakeUsbBackend()); },
			async usbUnplug() { await vm.usb.detach(port.slot); },
		};
		live.add(port);
		if (o.late && selected.length) {
			timer = setTimeout(async () => {
				try {
					const modules = await load();
					if (live.has(port)) await vm.addPacks(modules);
				} catch (error) { loadError = error; }
			}, o.late);
		}
		vm.exited.then(() => { clearTimeout(timer); live.delete(port); });
		return port;
	}

	return {
		name: `node ${process.version}`,
		start,
		makeDisk,
		hasDisk: (name) => existsSync(diskFile(name)),
		/** Make the disk NAME and the snapshot NAME from the golden files. */
		async installGolden(dir, name) {
			await makeDisk(name, null, readFileSync(path.join(dir, "golden.disk.gz")));
			const disk = await sdk.openDisk(diskFile(name));
			const state = disk.snapshotState();
			await disk.close?.();
			snapshots.set(name, sdk.encodeSnapshot(bindGolden(sdk.decodeSnapshot(gunzipSync(readFileSync(path.join(dir, "golden.snap.gz")))), state)));
		},
		async close() { for (const p of live) await p.kill().catch(() => {}); server?.close(); },
	};
}

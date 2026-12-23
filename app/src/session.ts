// SPDX-License-Identifier: 0BSD
// The life of the machine in one tab: the start (golden, resumed or cold),
// the new identity of a golden machine, the stop while the page is hidden,
// and a new start after a fault. It has no text for the user and no DOM.

import type { Machine, MachineOptions } from "../../mem/src/machine.ts";
import type { Note } from "./disks.ts";
import type { NetOrder, NetReport } from "./net-worker.ts";
import { DIR, DISK_PATH, imageRecord, type Config, type Extra, type Site } from "./site.ts";

/** The steps of a start, in their order. */
export type Step = "kernel" | "disk" | "memory" | "boot" | "name" | "ready";

export type SessionState = "off" | "starting" | "running" | "saving" | "asleep" | "failed" | "gone";

export interface SessionOptions {
	site: Site;
	config: Config;
	/** The address of the page. */
	page: URL;
	/** The address of the scripts of this build. */
	base: string;
	relay: string[];
	memoryMiB: number;
	/** The image that the machine on the disk was made with, if the page knows it. */
	image?: Site["image"] | null;
	/** The machine has this image: keep it for the next start. */
	onImage?: (i: Site["image"]) => void;
	open: (o: MachineOptions) => Promise<Machine>;
	/** Take these in place of the site's. For the tests. */
	machine?: Partial<MachineOptions>;
	extra?: object;
	/** Ask the user for nothing and use no golden machine. */
	cold?: boolean;
	/** Fetch the rest of the image while Linux is quiet, so that it works without internet. Default true. */
	background?: boolean;
	/** Hidden and quiet for this long: save the machine and give its memory back. Default 10 minutes. */
	sleepAfterMs?: number;
	/** Times for keep() (KEEP). */
	keep?: Partial<typeof KEEP>;
}

const SNAPSHOT = "/usr/lib/podos/web-snapshot";
/**
 * A quiet machine is saved while it goes on, so that a tab that ends without
 * a word comes back with its programs. The save is good until the guest
 * writes to its disk, and costs a pause of some tenths of a second. A key of
 * the user stops it.
 */
const KEEP = {
	/** Quiet for this long, with the page hidden or visible. */
	hiddenMs: 8000, visibleMs: 20_000,
	/** At least this long between two saves. */
	hiddenEveryMs: 60_000, visibleEveryMs: 2 * 60_000,
};

/** Faults in a row, each soon after a start, before the user must decide. */
const FAULTS = 3;
const SOON_MS = 60_000;

/** Events: step (Step), save (call its detail with the work to do before the save), progress ({done, all}), state (SessionState), output (Uint8Array), net (NetReport), log (string), off (why), fail (Error). */
export class Session extends EventTarget {
	readonly o: SessionOptions;
	state: SessionState = "off";
	machine: Machine | null = null;
	net: NetReport | null = null;
	/** How the last start went, for the tests and the status line. */
	how: "resumed" | "booted" | "source" | null = null;
	/** Why the saved machine was not used. */
	why: string | null = null;
	readyMs = 0;
	/** The memory of the machine. A change needs a start. */
	memoryMiB: number;
	#net: Worker;
	#module: Promise<WebAssembly.Module> | null = null;
	#translated: Promise<WebAssembly.Module[]> | null = null;
	#faults: number[] = [];
	#hiddenSince = document.visibilityState === "hidden" ? Date.now() : 0;
	#sleepTry = 0;
	/** The first worker of a start is on its way. A compaction also starts a worker, but the user does not wait for it. */
	#opening = false;
	#keptAt = 0;
	/** The worker of this start was replaced once. */
	#lean = false;
	#typedAt = 0;
	#image: Site["image"];
	/** The image that the disk asks for, if it is another one. */
	#other: string | null = null;
	#timer: ReturnType<typeof setInterval>;

	constructor(o: SessionOptions) {
		super();
		this.o = o;
		this.#image = o.image ?? o.site.image;
		this.memoryMiB = o.memoryMiB;
		this.#net = new Worker(new URL("net-worker.js", o.base), { type: "module", name: "net" });
		this.#net.onmessage = ({ data }: MessageEvent<NetReport>) => this.#emit("net", (this.net = data));
		this.setRelay(o.relay);
		document.addEventListener("visibilitychange", this.#onVisible);
		this.#timer = setInterval(() => void this.#watch(), 2000);
	}

	#emit(type: string, detail?: unknown): void {
		this.dispatchEvent(new CustomEvent(type, { detail }));
	}

	#set(s: SessionState): void {
		if (this.state === s) return;
		this.state = s;
		this.#emit("state", s);
	}

	setRelay(relay: string[]): void {
		const { relayFile, mirrors = {} } = this.o.config;
		this.#net.postMessage({ t: "road", relay, file: relayFile ? new URL(relayFile, this.o.page).href : null, mirrors } satisfies NetOrder);
	}

	/** The compiled kernel. The browser's HTTP cache keeps the file, and V8 its compiled code. */
	#kernel(): Promise<WebAssembly.Module> {
		void this.#packs();
		return this.#module ??= loadWasm(new URL(this.o.site.kernel.url, this.o.page)).catch((e) => {
			this.#module = null;
			throw e;
		});
	}

	/** The translated code. Linux also runs without it, only slower, so a pack that does not arrive is left out. */
	#packs(): Promise<WebAssembly.Module[]> {
		return this.#translated ??= Promise.all((this.o.site.packs ?? []).map((p) => loadWasm(new URL(p.url, this.o.page)).catch((e) => {
			this.#emit("log", `a pack is left out: ${(e as Error).message}`);
			return null;
		}))).then((all) => all.filter((m) => m !== null));
	}

	#options(module: WebAssembly.Module, packs: WebAssembly.Module[]): MachineOptions {
		const page = this.o.page.href, { site } = this.o, image = this.#image;
		// The golden machine belongs to the image and the size of memory of the site.
		const golden = image.sha256 === site.image.sha256 && this.memoryMiB === site.memoryMiB ? site.golden : null;
		const extra: Extra = {
			disk: { path: DISK_PATH, bytes: site.diskGiB * 2 ** 30 },
			image: { ...image, base: page }, golden: golden && !this.o.cold ? { ...golden, base: page } : null,
			...this.o.extra,
		};
		return {
			module, kernelId: site.kernel.id, dir: DIR, base: this.o.base, netWorker: this.#net, extra, savesStopped: true, packs,
			image: { url: new URL(`${image.dir}/`, page).href, sha256: image.sha256, background: this.o.background ?? true },
			data: { name: DISK_PATH },
			boot: { memoryMiB: this.memoryMiB, cpus: 1, codeCacheMiB: 9, cmdline: site.cmdline },
			// This class puts the machine to sleep itself, because the guest must hear of it first.
			policy: { suspendAfterMs: Infinity },
			...this.o.machine,
		};
	}

	/** Start the machine, in the way that its files allow. */
	async start(): Promise<void> {
		const t0 = performance.now();
		this.#set("starting");
		this.#emit("step");
		try {
			const module = await this.#kernel();
			this.#emit("step", "disk");
			await this.#open(module).catch(async (e) => {
				const image = this.#other && await imageRecord(this.o.site, this.o.page, this.#other, this.o.image ?? null);
				if (!image || image.sha256 === this.#image.sha256) throw e;
				this.#close();
				this.#image = image;
				await this.#open(module);
			});
			this.o.onImage?.(this.#image);
			this.readyMs = performance.now() - t0;
			this.#emit("step", "ready");
			this.#set("running");
			if (document.visibilityState === "visible") return;
			this.#hiddenSince = Date.now();
		} catch (e) {
			this.#close();
			if ((this.state as SessionState) === "gone") return;
			this.#set("failed");
			this.#emit("fail", e);
		}
	}

	async #open(module: WebAssembly.Module): Promise<void> {
		let mine: Machine | null = null;
		this.#opening = true;
		const m = await this.o.open({ ...this.#options(module, await this.#packs()), onCreate: (x) => this.#listen(mine = this.machine = x) });
		if (mine !== this.machine) throw new Error("the machine was closed during its start");
		this.#opening = false;
		this.#lean = m.report!.how === "resumed";
		const { how, why } = m.report!;
		this.how = how;
		this.why = why ?? null;
		if (how === "booted") this.#emit("step", "boot");
		if (how !== "source") {
			// The network of this page is a new one for the saved machine.
			if (how === "resumed") void m.ready.then(() => m.exec(`${SNAPSHOT} post`)).catch((e) => this.#emit("log", String(e)));
			return;
		}
		// Until the copy has its own identity, nobody uses it.
		this.#emit("step", "name");
		const r = await m.exec(`${SNAPSHOT} new`);
		if (r.exitCode === 0) return;
		// The copy has no identity of its own. A cold boot from the same disk makes one.
		this.#emit("log", `web-snapshot new: exit ${r.exitCode}: ${r.stderr}`);
		this.#close();
		return this.#open(module);
	}

	#listen(m: Machine): void {
		const on = (type: string, fn: (d: never) => void) => m.addEventListener(type, (e) => {
			if (this.machine === m) fn((e as CustomEvent).detail as never);
		});
		on("output", (d: Uint8Array) => this.#emit("output", d));
		on("log", (d: string) => this.#emit("log", d));
		on("stats", (d) => this.#emit("stats", d));
		on("compaction", (d) => this.#emit("compaction", d));
		on("note", (n: Note) => this.#note(n));
		on("exit", (x: { code: number; reason: string; kind: string }) => this.#exit(x));
	}

	#note(n: Note): void {
		if (n.t === "other-image") this.#other = n.sha256;
		else if (n.t === "disk" && this.#opening) this.#emit("step", n.golden ? "memory" : "boot");
		else if (n.t === "golden") this.#emit("progress", { done: n.done, all: n.all });
		else if (n.t === "no-golden") this.#emit("log", `the ready machine of the site is not used: ${n.why}`);
		this.#emit("note", n);
	}

	#exit(x: { code: number; reason: string; kind: string }): void {
		this.#emit("log", `the guest ended: ${x.kind} ${x.code} ${x.reason}`);
		this.#close();
		if (x.kind === "halt" && x.code !== 2) {
			this.#set("off");
			return this.#emit("off", "off");
		}
		const now = Date.now();
		if (x.kind !== "halt") this.#faults = [...this.#faults.filter((t) => now - t < SOON_MS), now];
		if (this.#faults.length >= FAULTS) {
			this.#set("failed");
			return this.#emit("fail", new Error(x.reason));
		}
		this.#emit("off", x.kind === "halt" ? "restart" : "fault");
		void this.start();
	}

	#close(): void {
		const m = this.machine;
		this.machine = null;
		m?.close();
	}

	// --- hidden pages ------------------------------------------------------------

	#onVisible = () => {
		if (document.visibilityState === "hidden") {
			this.#hiddenSince = Date.now();
			// The tab can end now without another word.
			if (this.state === "running") void this.machine?.sync().catch(() => {});
		} else {
			this.#hiddenSince = 0;
			if (this.state === "asleep") void this.wake();
		}
	};

	/** A quiet guest: put it to sleep if the page is hidden for long, or save it while it goes on. */
	async #watch(): Promise<void> {
		const m = this.machine, s = m?.stats, now = Date.now(), after = this.o.sleepAfterMs ?? 10 * 60_000, hidden = this.#hiddenSince;
		// A guest that works is not stopped.
		if (!m || this.state !== "running" || m.state !== "running" || !s || s.sessions || s.quietSince === null) return;
		const quiet = now - Math.max(s.quietSince, this.#typedAt);
		if (hidden && now - hidden >= after && quiet >= Math.min(after, 5000) && now - this.#sleepTry >= Math.min(after, 60_000)) {
			this.#sleepTry = now;
			await this.sleep().catch((e) => this.#emit("log", `sleep: ${(e as Error).message}`));
			if (document.visibilityState === "visible") void this.wake();
			return;
		}
		const k = { ...KEEP, ...this.o.keep };
		if (s.saved || quiet < (hidden ? k.hiddenMs : k.visibleMs) || now - this.#keptAt < (hidden ? k.hiddenEveryMs : k.visibleEveryMs)) return;
		this.#keptAt = now;
		await this.keep().catch((e) => this.#emit("log", `keep: ${(e as Error).message}`));
	}

	/** The page stores the screen with the machine. */
	async #beforeSave(): Promise<void> {
		const work: Promise<unknown>[] = [];
		this.#emit("save", (p: Promise<unknown>) => work.push(p));
		await Promise.allSettled(work);
	}

	/**
	 * Save the machine and let it go on. The first time after a start, a new
	 * worker goes on with it: that also gives back what the start left in the
	 * old one (the download, free pages of the boot, garbage of the scripts).
	 */
	async keep(): Promise<void> {
		const m = this.machine;
		if (!m || this.state !== "running") throw new Error(`the machine is ${this.state}`);
		await this.#beforeSave();
		if (!this.#lean) {
			this.#lean = true;
			const c = await m.compact();
			return this.#emit("log", `kept, with a new worker: ${(c.freeze.bytes / 1e6).toFixed(0)} MB in ${Math.round(c.ms)} ms`);
		}
		const t0 = performance.now(), { bytes } = await m.freeze();
		await m.resume();
		this.#emit("log", `kept: ${(bytes / 1e6).toFixed(0)} MB in ${Math.round(performance.now() - t0)} ms`);
	}

	/** Save the machine and give its memory back. If it cannot be saved, it runs on and this rejects. */
	async sleep(): Promise<void> {
		const m = this.machine;
		if (!m || this.state !== "running") throw new Error(`the machine is ${this.state}`);
		this.#set("saving");
		try {
			await m.exec(`${SNAPSHOT} pre`);
			await this.#beforeSave();
			await m.suspend();
			this.#set("asleep");
		} catch (e) {
			void m.exec(`${SNAPSHOT} post`).catch(() => {});
			if (this.machine === m) this.#set("running");
			throw e;
		}
	}

	/** Go on after sleep(). The network of the page is the same one, so connections can go on. */
	async wake(): Promise<void> {
		const m = this.machine;
		if (!m || this.state !== "asleep") return;
		this.#set("starting");
		try {
			await m.resume();
			if (this.machine !== m) return;
			this.#set("running");
			await m.ready;
			await m.exec("systemctl start --no-block web-restored.target");
		} catch (e) {
			if (this.machine !== m) return;
			this.#close();
			this.#set("failed");
			this.#emit("fail", e);
		}
	}

	/** The user typed in this session. */
	get typed(): boolean {
		return this.#typedAt > 0;
	}

	write(data: string): void {
		this.#typedAt = Date.now();
		if (this.state === "asleep") void this.wake();
		this.machine?.write(data);
	}

	/** Stop as a real PC does: the programs end, and the disk is clean. */
	async powerOff(): Promise<void> {
		await this.machine?.exec("systemctl poweroff --no-block");
	}

	/** Start again as a real PC does, with another size of memory if it is given. */
	async restart(memoryMiB = this.memoryMiB): Promise<void> {
		this.memoryMiB = memoryMiB;
		await this.machine?.exec("systemctl reboot --no-block");
	}

	/** Save the machine for another tab, and end this session. */
	async leave(): Promise<void> {
		if (this.state === "running") await this.sleep().catch(() => this.machine?.sync());
		this.end();
	}

	/** End at once: another tab has the files, or the page erases them. */
	end(): void {
		this.#close();
		clearInterval(this.#timer);
		document.removeEventListener("visibilitychange", this.#onVisible);
		this.#net.terminate();
		this.#set("gone");
	}
}

const BIG = "bunix-big";

/**
 * Load a wasm file from the network or the HTTP cache. V8 keeps the compiled
 * code only for a file that comes this way, so the service worker lets it
 * pass. The copy in the Cache API is for a visit without a network after the
 * HTTP cache dropped the file.
 */
export async function loadWasm(url: URL): Promise<WebAssembly.Module> {
	const big = await caches.open(BIG).catch(() => null);
	try {
		const r = await fetch(url);
		if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
		const typed = /^application\/wasm\b/.test(r.headers.get("content-type") ?? "");
		const module = typed ? await WebAssembly.compileStreaming(r) : await WebAssembly.compile(await r.arrayBuffer());
		if (big && !(await big.match(url))) void keepCopy(big, url);
		return module;
	} catch (e) {
		const r = await big?.match(url);
		if (!r) throw e;
		return WebAssembly.compile(await r.arrayBuffer());
	}
}

/** The directory of the wasm files of a kind: /k/HASH/unkernel.wasm, /a/HASH/NAME.wasm. */
const shelf = (url: string) => url.split("/").at(-3);

/** Keep the copy, and remove those of older builds: another directory next to this one. */
async function keepCopy(big: Cache, url: URL): Promise<void> {
	try {
		await big.add(url);
		const dir = url.href.slice(0, url.href.lastIndexOf("/"));
		for (const k of await big.keys()) if (shelf(k.url) === shelf(url.href) && !k.url.startsWith(dir)) await big.delete(k);
	} catch {
		// There is no room, or the network is gone. The HTTP cache has the file.
	}
}

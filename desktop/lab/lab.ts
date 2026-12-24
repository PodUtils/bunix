// SPDX-License-Identifier: 0BSD
// The test page: one machine and its desktop, with options in the address,
// and window.lab for the test program.
//
//   ?image=URL&sha=HEX   the image (sha: its identity, for snapshots)
//   &mem=MiB &cpus=N &paint=auto|webgl2|2d &cmd=KERNEL ARGUMENTS &packs=URL,URL
//   &relay=ws://... &relays=FILE   the ways out (web/app, config.json)
//   &record              count the guest's code for a pack (lab.machine.ask("packs"))
//   &profile             sample the guest's code (lab.machine.ask("profile"))

import { Machine, type MachineOptions } from "../../mem/src/machine.ts";
import type { FromPane } from "../src/pane-messages.ts";
import { Programs, type Shown } from "../src/programs.ts";
import type { Rect } from "../src/protocol.ts";
import { DesktopView } from "../src/view.ts";
import type { ToViewer } from "./viewer.ts";

const q = new URLSearchParams(location.search), dec = new TextDecoder();
const num = (k: string, d: number) => Number(q.get(k) ?? d);
const t0 = performance.now();

export class Lab {
	machine: Machine | null = null;
	view = new DesktopView(document.getElementById("desk")!, { painter: (q.get("paint") ?? "auto") as "auto", onDraw: (r, at) => this.drawn(r, at) });
	programs = new Programs(this.view);
	shown = new Map<number, Shown>();
	console = "";
	log: string[] = [];
	failed: string | null = null;
	/** Milliseconds since the start of the page. */
	times: Record<string, number> = {};
	/** Each drawing: its time and the parts. Kept while a test records. */
	draws: { at: number; rects: readonly Rect[] }[] = [];
	recording = false;
	frames = 0;
	#waits: { from: number; area: Rect | null; done: (at: number) => void }[] = [];

	drawn(rects: readonly Rect[], at: number): void {
		this.frames++;
		if (this.recording) this.draws.push({ at, rects });
		this.#waits = this.#waits.filter((w) => {
			if (at < w.from || (w.area && !rects.some((r) => touches(r, w.area!)))) return true;
			w.done(at);
			return false;
		});
	}

	/** Resolves with the time of the next drawing in this area. */
	nextDraw(area: Rect | null = null): Promise<number> {
		return new Promise((done) => this.#waits.push({ from: performance.now(), area, done }));
	}

	async start(): Promise<void> {
		const net = new Worker(new URL("net-worker.js", import.meta.url), { type: "module", name: "net" }), url = new URL(q.get("image")!, location.href);
		// relays=FILE: the relays of a site, as web/app takes them.
		net.postMessage({ t: "road", relay: q.get("relay")?.split(",") ?? [], file: q.has("relays") ? new URL(q.get("relays")!, location.href).href : null, mirrors: {} });
		const size = Number((await fetch(url, { method: "HEAD" })).headers.get("content-length")), packs = q.get("packs")?.split(",") ?? [];
		const o: MachineOptions = {
			agent: { file: q.get("agent") ?? "/usr/lib/podos/guest", args: ["serve"] },
			kernelId: q.get("kernel") ?? "lab", abi: "lab", dir: "lab/machine", netWorker: net, base: import.meta.url, vmWorker: "lab-worker.js",
			image: { url: url.href, sha256: q.get("sha") ?? "0".repeat(64), size, dir: "lab/image", ramMiB: num("ram", 16) }, data: { name: "lab" },
			boot: { memoryMiB: num("mem", 1024), cpus: num("cpus", 1), codeCacheMiB: num("code", 24), cmdline: q.get("cmd") ?? "console=hvc0 rdinit=/init quiet kw.zram=50%" },
			packs: await Promise.all(packs.map((p) => WebAssembly.compileStreaming(fetch(p)))),
			extra: { diskBytes: num("disk", 16) * 2 ** 30, profile: q.has("profile"), record: q.has("record") },
			policy: false,
			onCreate: (m) => this.#listen(m),
		};
		await Machine.open(o);
		this.times.kernel = performance.now() - t0;
		await this.machine!.ready;
		this.times.user = performance.now() - t0;
	}

	#listen(m: Machine): void {
		this.machine = m;
		m.addEventListener("output", (e) => (this.console = (this.console + dec.decode((e as CustomEvent).detail as Uint8Array, { stream: true })).slice(-100_000)));
		m.addEventListener("log", (e) => this.log.push(`${Math.round(performance.now() - t0)} ${(e as CustomEvent).detail}`));
		m.addEventListener("exit", (e) => this.log.push(`exit ${JSON.stringify((e as CustomEvent).detail)}`));
		m.addEventListener("state", (e) => {
			this.log.push(`${Math.round(performance.now() - t0)} state ${(e as CustomEvent).detail}`);
			if ((e as CustomEvent).detail === "running") void this.connect();
		});
	}

	/** Join the view with the worker that runs now. */
	async connect(): Promise<void> {
		const c = new MessageChannel();
		await this.machine!.ask("desktop", c.port2, [c.port2]);
		this.view.connect(c.port1);
	}

	/** Give a window of a program a browser window of its own. Call it in a click, or with popups allowed. */
	open(id: number, width: number, height: number): void {
		const n = [1, 2, 3, 4, 5, 6, 7, 8].find((d) => !this.shown.has(d))!, win = window.open(`viewer.html?window=${id}&display=${n}&${q}`, "_blank", `popup,width=${width},height=${height}`);
		addEventListener("message", ({ data, ports: [port], source }) => {
			if (data?.t !== "viewer" || source !== win || !port) return;
			const post = (m: ToViewer, t: Transferable[] = []) => port.postMessage(m, t);
			const s = this.programs.show(id, { take: (m) => post({ t: "pane", m }), pictures: (p) => post({ t: "pictures", port: p }, [p]), placed: () => {}, gone: (why) => post({ t: "gone", why }) }, n);
			if (!s) return post({ t: "gone", why: "no display" });
			this.shown.set(n, s);
			port.onmessage = ({ data }) => s.out(data as FromPane);
			const title = () => post({ t: "title", title: this.programs.find(id)?.title ?? "" });
			title();
			this.programs.addEventListener("change", title);
		});
	}

	/** Run a shell command as root, or as the user of the desktop. */
	async sh(cmd: string, user = "root"): Promise<string> {
		const r = await this.machine!.exec({ file: "/bin/sh", args: ["-c", cmd], user });
		return r.stdout + (r.stderr ? `\n[stderr] ${r.stderr}` : "") + (r.exitCode ? `\n[exit ${r.exitCode}]` : "");
	}

	/** The part of this time in which the guest worked, 0 to 1. */
	async busy(ms: number): Promise<number> {
		type T = { idle: number; now: number };
		const a = await this.machine!.ask<T>("idle");
		await new Promise((r) => setTimeout(r, ms));
		const b = await this.machine!.ask<T>("idle");
		return 1 - (b.idle - a.idle) / (b.now - a.now);
	}

	/** Wait until the guest works less than `most` of the time for `ms`. Gives the page's time when that began. */
	async calm(ms = 1500, most = 0.2, timeoutMs = 240_000): Promise<number> {
		const step = 250, end = performance.now() + timeoutMs;
		for (let since = 0; ;) {
			const t = performance.now(), b = await this.busy(step);
			if (b > most) since = 0;
			else since ||= t;
			if (since && performance.now() - since >= ms) return since;
			if (performance.now() > end) throw new Error("the guest does not come to rest");
		}
	}

	/** Pixels of the picture, as the guest drew them: BGRX. */
	pixels(r: Rect): number[] {
		const s = this.view.screen!, out: number[] = [], p = s.pixels!;
		for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) {
			const i = s.offset + y * s.stride + x * 4;
			out.push((p[i + 2]! << 16) | (p[i + 1]! << 8) | p[i]!);
		}
		return out;
	}
}

const touches = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const lab = new Lab();
(window as unknown as { lab: Lab }).lab = lab;
lab.start().catch((e: Error) => (lab.failed = `${e.name}: ${e.message}`));

// SPDX-License-Identifier: 0BSD
// Drives the test page (lab/) as a person does: a real Chromium in a cgroup
// scope of its own, mouse and keyboard through the browser, and the page's
// own clock for all times.
//
// Environment: CHROME, PLAYWRIGHT, WORK (a real disk), OUT (build.sh), IMAGE
// (an erofs image with its .id beside it), FILES (see overlay()).

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { Chrome } from "../../app/test/chrome.ts";
import { Browser, type Page } from "../../mem/test/browser.ts";
import { serve, type TestServer } from "../../mem/test/serve.ts";
import { WinBrowser } from "./browser-win.ts";
import type { Rect } from "../src/protocol.ts";

export interface Mouse {
	move(x: number, y: number, o?: { steps?: number }): Promise<void>;
	down(o?: object): Promise<void>;
	up(o?: object): Promise<void>;
	click(x: number, y: number, o?: object): Promise<void>;
	dblclick(x: number, y: number, o?: object): Promise<void>;
	wheel(dx: number, dy: number): Promise<void>;
}
type LabPage = Page & {
	mouse: Mouse;
	keyboard: { press(k: string, o?: object): Promise<void>; type(t: string, o?: object): Promise<void>; down(k: string): Promise<void>; up(k: string): Promise<void> };
	screenshot(o: object): Promise<Uint8Array>;
	setViewportSize(o: { width: number; height: number }): Promise<void>;
};

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const median = (v: number[]): number => [...v].sort((a, b) => a - b)[(v.length - 1) >> 1] ?? NaN;

export interface DeskOptions {
	name: string;
	image?: string;
	memMiB?: number;
	cpus?: number;
	paint?: "auto" | "webgl2" | "2d";
	relay?: string;
	cmd?: string;
	/** Keep the profile of an earlier run. */
	keep?: boolean;
	size?: { width: number; height: number };
	/** The memory limit of the browser's cgroup. */
	limitMiB?: number;
	args?: string[];
	/** More of the address of the page. */
	query?: string;
}

export class Desk {
	readonly o: DeskOptions;
	server!: TestServer;
	browser!: Browser | WinBrowser | Chrome;
	page!: LabPage;

	constructor(o: DeskOptions) {
		this.o = o;
	}

	static async open(o: DeskOptions): Promise<Desk> {
		const d = new Desk(o);
		await d.start();
		return d;
	}

	get url(): string {
		const { image = process.env.IMAGE!, memMiB = 1024, cpus = 1, paint, relay, cmd } = this.o;
		const p = new URLSearchParams({ image: `/img/${basename(image)}`, sha: Buffer.from(basename(image).padEnd(32, ".")).toString("hex").slice(0, 64), mem: String(memMiB), cpus: String(cpus) });
		if (paint) p.set("paint", paint);
		if (relay) p.set("relay", relay);
		if (cmd) p.set("cmd", cmd);
		return `http://127.0.0.1:${this.server.port}/index.html?${p}${this.o.query ? `&${this.o.query}` : ""}`;
	}

	async start(): Promise<void> {
		const { name, image = process.env.IMAGE!, keep, limitMiB, args = [] } = this.o;
		const profile = `${process.env.WORK}/${name}`;
		if (!keep) rmSync(profile, { recursive: true, force: true });
		if (!this.server) {
			// Register the profile once so a later test can remove it after an interruption.
			const registry = new URL("../../mem/test/leftovers.ts", import.meta.url);
			if (existsSync(registry)) await (await import(registry.href)).own(profile);
		}
		this.server ??= await serve(0, { "/": `${process.env.OUT}/lab`, "/img/": dirname(image) });
		// Clipboard reads and writes as on a page that the user looks at.
		const all = ["--autoplay-policy=no-user-gesture-required", ...args];
		if (process.platform === "win32") this.browser = await WinBrowser.launch(name, { args: all });
		else if (process.env.DESK_NO_SCOPE === "1") {
			if (limitMiB) throw new Error("a browser memory limit needs a systemd scope");
			this.browser = await Chrome.launch(`${process.env.WORK}/${name}`, { args: all });
		} else this.browser = await Browser.launch(name, { limitMiB, args: all });
		this.page = this.browser.ctx.pages()[0]! as LabPage;
		this.page.on("pageerror", (e: never) => console.log("page error:", (e as Error).message));
		if (this.o.size) await this.page.setViewportSize(this.o.size);
	}

	/** Load the page, and wait until a program of the guest answers. */
	async boot(): Promise<Record<string, number>> {
		await this.page.goto(this.url);
		await this.page.waitForFunction("window.lab && (lab.failed || lab.times.user)", null, { timeout: 120_000, polling: 100 });
		const f = await this.eval<string | null>("lab.failed");
		if (f) throw new Error(`the machine did not start: ${f}\n${(await this.eval<string[]>("lab.log")).join("\n")}`);
		return this.eval("lab.times");
	}

	/**
	 * Copy the directories of FILES (with ":" between them) over the files of
	 * the image, to test a change without a new image. Call it before the
	 * desktop starts. PREP: a command after that, for the caches that a build
	 * makes (feature/hook.sh).
	 */
	async overlay(dirs = process.env.FILES): Promise<void> {
		for (const dir of dirs?.split(":").filter(Boolean) ?? []) {
			const tar = execFileSync("tar", ["czf", "-", "--owner=0", "--group=0", "-C", dir, "."], { maxBuffer: 1 << 28 }).toString("base64");
			for (let at = 0; at < tar.length; at += 60_000) await this.sh(`echo ${tar.slice(at, at + 60_000)} | base64 -d >>/var/tmp/files.tgz`);
			const said = await this.sh("tar xzf /var/tmp/files.tgz --keep-directory-symlink -C / && rm /var/tmp/files.tgz && systemctl daemon-reload");
			if (said.trim()) throw new Error(`FILES ${dir}: ${said}`);
			// The manager of the user runs already, with the units of the image.
			await this.sh("XDG_RUNTIME_DIR=/run/user/1000 systemctl --user daemon-reload", "user");
		}
		if (dirs && process.env.PREP) {
			const out = await this.sh(`(${process.env.PREP}) >/dev/null; echo rc=$?`);
			if (!/rc=0/.test(out)) throw new Error(`PREP: ${out}`);
		}
	}

	/** Memory of the browser in MiB: `tab` is the process of the page, `all` is every process of this browser. Private and shared memory, no files. */
	memory(): { tab: number; all: number } {
		if (this.browser instanceof WinBrowser) return this.browser.memory();
		if (this.browser instanceof Chrome) throw new Error("desktop memory measurements on Linux need a systemd scope");
		let tab = 0, all = 0;
		for (const p of this.browser.pids()) {
			try {
				const s = readFileSync(`/proc/${p}/status`, "utf8"), n = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(s)?.[1] ?? 0) / 1024;
				all += n("RssAnon");
				tab = Math.max(tab, n("RssAnon") + n("RssShmem"));
			} catch {
				// It ended.
			}
		}
		return { tab, all: all + Number(/^shmem (\d+)/m.exec(readFileSync(`${this.browser.cgroup}/memory.stat`, "utf8"))?.[1] ?? 0) / 1048576 };
	}

	/** MiB of memory that programs of the guest hold: what is not available. */
	async guestUsed(): Promise<number> {
		return Number(await this.sh("awk '/MemTotal/{t=$2}/MemAvailable/{a=$2}END{print (t-a)/1024}' /proc/meminfo"));
	}

	/** MiB that the page fetched of the image. */
	fetched(): number {
		let n = 0;
		for (const [p, h] of this.server.hits) if (p.startsWith("/img/")) n += h.bytes;
		return n / 1048576;
	}

	/** The page reads and writes the clipboard without a question. */
	async allowClipboard(): Promise<void> {
		await (this.browser.ctx as unknown as { grantPermissions(p: string[]): Promise<void> }).grantPermissions(["clipboard-read", "clipboard-write"]);
	}

	eval<T>(js: string): Promise<T> {
		return this.page.evaluate(js) as Promise<T>;
	}

	sh(cmd: string, user = "root"): Promise<string> {
		return this.eval(`lab.sh(${JSON.stringify(cmd)}, ${JSON.stringify(user)})`);
	}

	/** Run a shell command as the user, in the session that `session` names, and do not wait for it. */
	async until<T>(what: string, fn: () => Promise<T | null | false | undefined | "">, timeoutMs = 60_000, everyMs = 100): Promise<T> {
		for (const end = Date.now() + timeoutMs; ;) {
			const v = await fn();
			if (v) return v;
			if (Date.now() > end) throw new Error(`timeout: ${what}`);
			await sleep(everyMs);
		}
	}

	/** Start recording drawings, run `fn`, and give what was drawn. */
	async record(fn: () => Promise<unknown>, afterMs = 500): Promise<{ at: number; rects: Rect[] }[]> {
		await this.eval("(lab.draws = [], lab.recording = true, 0)");
		await fn();
		await sleep(afterMs);
		return this.eval("(lab.recording = false, lab.draws)");
	}

	/** Milliseconds from the browser's key event to the first drawing in `area`. */
	async keyDelay(key: string, area: Rect | null = null, timeoutMs = 5000): Promise<number> {
		await this.eval(`(window.kd = new Promise((ok, no) => {
			addEventListener("keydown", (e) => lab.nextDraw(${JSON.stringify(area)}).then((t) => ok(t - e.timeStamp)), { once: true, capture: true });
			setTimeout(() => no(new Error("no drawing after the key ${key}")), ${timeoutMs});
		}), 0)`);
		await this.page.keyboard.press(key);
		return this.eval("window.kd");
	}

	/** Wait until nothing was drawn for `quietMs`; gives the page's time of the last drawing. */
	async quiet(quietMs = 1000, timeoutMs = 120_000): Promise<number> {
		return this.eval(`new Promise((ok, no) => {
			let n = lab.frames, at = performance.now(); const end = at + ${timeoutMs};
			const t = setInterval(() => { const now = performance.now();
				if (lab.frames !== n) { n = lab.frames; at = now; }
				if (now - at >= ${quietMs}) { clearInterval(t); ok(at); }
				if (now > end) { clearInterval(t); no(new Error("the screen does not come to rest")); } }, 20);
		})`);
	}

	async shot(file: string): Promise<void> {
		await this.page.screenshot({ path: file });
	}

	async close(): Promise<void> {
		try {
			await this.browser?.close();
		} finally {
			await this.server?.close();
		}
	}
}

// SPDX-License-Identifier: 0BSD
// Drives the test page (lab/) as a person does: a real Chromium in a cgroup
// scope of its own, mouse and keyboard through the browser, and the page's
// own clock for all times.
//
// Environment: CHROME, PLAYWRIGHT, WORK (a real disk), OUT (build.sh), IMAGE
// (an erofs image with its .id beside it).

import { rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { Browser, type Page } from "../../mem/test/browser.ts";
import { serve, type TestServer } from "../../mem/test/serve.ts";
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
}

export class Desk {
	readonly o: DeskOptions;
	server!: TestServer;
	browser!: Browser;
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
		return `http://127.0.0.1:${this.server.port}/index.html?${p}`;
	}

	async start(): Promise<void> {
		const { name, image = process.env.IMAGE!, keep, limitMiB, args = [] } = this.o;
		if (!keep) rmSync(`${process.env.WORK}/${name}`, { recursive: true, force: true });
		this.server ??= await serve(0, { "/": `${process.env.OUT}/lab`, "/img/": dirname(image) });
		// Clipboard reads and writes as on a page that the user looks at.
		this.browser = await Browser.launch(name, { limitMiB, args: ["--autoplay-policy=no-user-gesture-required", ...args] });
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
		await this.browser.close();
		await this.server.close();
	}
}

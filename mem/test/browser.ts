// SPDX-License-Identifier: 0BSD
// A real Chromium with a profile on disk, in a cgroup scope of its own, so
// that its memory can be read and its peak is not mixed with other programs.
//
// On Windows there is no such scope: launch() and kill() work there, and the
// numbers of the memory do not.
//
// Environment: CHROME (the browser), PLAYWRIGHT (the path of playwright-core),
// WORK (a directory on a real disk for the profiles).

import { own } from "./leftovers.ts";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

/** The few parts of Playwright that the tests use. */
export interface Page {
	goto(url: string): Promise<unknown>;
	evaluate<T, A>(fn: string | ((arg: A) => T | Promise<T>), arg?: A): Promise<T>;
	waitForFunction(fn: string | (() => unknown), arg?: unknown, opts?: { timeout?: number; polling?: number }): Promise<unknown>;
	close(): Promise<void>;
	url(): string;
	on(ev: string, fn: (x: never) => void): void;
	bringToFront(): Promise<void>;
}
interface Context {
	pages(): Page[];
	newPage(): Promise<Page>;
	close(): Promise<void>;
	setOffline(v: boolean): Promise<void>;
}

const need = (k: string) => process.env[k] ?? (() => { throw new Error(`set ${k}`); })();
export const WORK = need("WORK");
const WINDOWS = process.platform === "win32";

export interface Mem {
	/** Sum of RssAnon of all processes in the Linux browser scope, in MiB. */
	rssAnon: number;
	/** PSS of all processes of the browser, in MiB. */
	pss: number;
	/** The largest process (the renderer with the kernel's worker). */
	top: number;
	/** memory.peak of the scope, with the page cache of its files. */
	peak: number;
	/** memory.current without the page cache of files: anonymous and shared memory, in MiB. */
	anon: number;
}

const field = (s: string, name: string) => Number(new RegExp(`^${name}:?\\s+(\\d+)`, "m").exec(s)?.[1] ?? 0);

export class Browser {
	readonly ctx: Context;
	readonly cgroup: string;
	/** The name of its profile, which only this browser has in its command line. */
	readonly #profile: string;
	private constructor(ctx: Context, cgroup: string, profile = "") {
		this.ctx = ctx;
		this.cgroup = cgroup;
		this.#profile = profile;
	}

	static async launch(profile: string, { limitMiB = 0, headless = true, args = [] as string[] } = {}): Promise<Browser> {
		const { chromium } = createRequire(import.meta.url)(need("PLAYWRIGHT")) as { chromium: { launchPersistentContext(d: string, o: object): Promise<Context> } };
		mkdirSync(WORK, { recursive: true });
		own(join(WORK, profile));
		mkdirSync(`${WORK}/${profile}`, { recursive: true });
		if (WINDOWS) {
			const ctx = await chromium.launchPersistentContext(`${WORK}/${profile}`, { executablePath: need("CHROME"), headless, args, viewport: { width: 1000, height: 700 } });
			return new Browser(ctx, "", profile);
		}
		const unit = `bxmem-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, sh = `${WORK}/${unit}.sh`;
		writeFileSync(sh, `#!/bin/sh\nexec systemd-run --user --scope -q --collect --unit=${unit} -p MemoryAccounting=yes ${limitMiB ? `-p MemoryMax=${limitMiB}M` : ""} env DBUS_SESSION_BUS_ADDRESS=disabled: '${need("CHROME")}' "$@"\n`);
		chmodSync(sh, 0o755);
		const ctx = await chromium.launchPersistentContext(`${WORK}/${profile}`, {
			executablePath: sh, headless, args: ["--no-sandbox", ...args], viewport: { width: 1000, height: 700 },
		});
		const cg = execFileSync("systemctl", ["--user", "show", "-p", "ControlGroup", "--value", `${unit}.scope`], { encoding: "utf8" }).trim();
		if (!cg) throw new Error(`the scope ${unit} is not there`);
		return new Browser(ctx, `/sys/fs/cgroup${cg}`);
	}

	pids(): number[] {
		if (WINDOWS) {
			const list = `Get-CimInstance Win32_Process -Filter "Name='${basename(need("CHROME"))}'" | Where-Object { $_.CommandLine -like '*${this.#profile}*' } | ForEach-Object { $_.ProcessId }`;
			return execFileSync("powershell", ["-NoProfile", "-Command", list], { encoding: "utf8" }).split(/\s+/).filter(Boolean).map(Number);
		}
		try {
			return readFileSync(`${this.cgroup}/cgroup.procs`, "utf8").split("\n").filter(Boolean).map(Number);
		} catch {
			return []; // The scope ends with its last process.
		}
	}

	/** The renderer with the most memory: the one with the machine. */
	renderer(): number {
		let best = 0, most = -1;
		for (const p of this.pids()) {
			try {
				if (!readFileSync(`/proc/${p}/cmdline`, "latin1").includes("--type=renderer")) continue;
				const m = field(readFileSync(`/proc/${p}/smaps_rollup`, "utf8"), "Pss");
				if (m > most) [best, most] = [p, m];
			} catch {}
		}
		return best;
	}

	mem(): Mem {
		let pss = 0, top = 0, rssAnon = 0;
		for (const p of this.pids()) {
			try {
				rssAnon += field(readFileSync(`/proc/${p}/status`, "utf8"), "RssAnon");
				const v = field(readFileSync(`/proc/${p}/smaps_rollup`, "utf8"), "Pss");
				pss += v;
				top = Math.max(top, v);
			} catch {}
		}
		const st = readFileSync(`${this.cgroup}/memory.stat`, "utf8");
		return {
			pss: pss / 1024, top: top / 1024, rssAnon: rssAnon / 1024,
			peak: Number(readFileSync(`${this.cgroup}/memory.peak`, "utf8")) / 1048576,
			anon: (field(st, "anon") + field(st, "shmem")) / 1048576,
		};
	}

	/** Kill processes of this browser only: the renderer, or all of them. */
	kill(what: "renderer" | "browser"): void {
		const pids = what === "renderer" ? [this.renderer()] : this.pids();
		for (const p of pids) if (p) try { process.kill(p, "SIGKILL"); } catch {}
	}

	/** Wait until no process of the browser is left. */
	async gone(): Promise<void> {
		for (let i = 0; i < 200 && this.pids().length; i++) await new Promise((r) => setTimeout(r, 25));
	}

	async close(): Promise<void> {
		await this.ctx.close().catch(() => {});
		await this.gone();
		if (this.pids().length) this.kill("browser");
	}
}

/** Samples anonymous memory of the scope, because memory.peak also counts the page cache. */
export class PeakSampler {
	max = 0;
	#t: ReturnType<typeof setInterval>;
	constructor(b: Browser, everyMs = 20) {
		this.#t = setInterval(() => {
			try {
				const st = readFileSync(`${b.cgroup}/memory.stat`, "utf8");
				this.max = Math.max(this.max, (field(st, "anon") + field(st, "shmem")) / 1048576);
			} catch {}
		}, everyMs);
		// A failed test must not wait for the sampler.
		this.#t.unref();
	}
	stop(): number {
		clearInterval(this.#t);
		return this.max;
	}
}

/** The files of the origin's file system in a profile (Chromium stores them as plain files). */
export function opfsFiles(profile: string): string[] {
	const root = `${WORK}/${profile}/Default/File System`;
	return existsSync(root) ? readdirSync(root, { recursive: true, encoding: "utf8" }).map((f) => `${root}/${f}`) : [];
}

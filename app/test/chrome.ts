// SPDX-License-Identifier: 0BSD
// A real Chromium with a profile on a disk, for the build of the golden
// machine and the end-to-end tests. It is one group of processes, so a test
// can kill all of it, or only the process of the page.
//
//   CHROME         the browser
//   NODE_PATH_DIR  a node_modules directory with playwright-core
//   TEST_WORK      a directory on a real disk for the profiles (not a tmpfs)

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

export interface Page {
	goto(url: string): Promise<unknown>;
	reload(): Promise<unknown>;
	evaluate<T, A>(fn: string | ((arg: A) => T | Promise<T>), arg?: A): Promise<T>;
	waitForFunction(fn: string, arg?: unknown, opts?: { timeout?: number; polling?: number }): Promise<unknown>;
	addInitScript(s: string): Promise<void>;
	click(sel: string): Promise<void>;
	fill(sel: string, text: string): Promise<void>;
	selectOption(sel: string, value: string): Promise<unknown>;
	press(sel: string, key: string): Promise<void>;
	textContent(sel: string): Promise<string | null>;
	setInputFiles(sel: string, file: string): Promise<void>;
	selectOption(sel: string, value: string): Promise<unknown>;
	waitForEvent(e: string, o?: object): Promise<{ saveAs(p: string): Promise<void>; setFiles(p: string): Promise<void> }>;
	screenshot(o: object): Promise<unknown>;
	close(o?: object): Promise<void>;
	on(ev: string, fn: (x: never) => void): void;
	bringToFront(): Promise<void>;
	setViewportSize(s: { width: number; height: number }): Promise<void>;
	keyboard: { type(s: string): Promise<void>; press(s: string): Promise<void> };
	context(): Context;
}
export interface Context {
	pages(): Page[];
	newPage(): Promise<Page>;
	close(): Promise<void>;
	setOffline(v: boolean): Promise<void>;
	addInitScript(s: string): Promise<void>;
	grantPermissions(p: string[]): Promise<void>;
	newCDPSession(p: Page): Promise<{ send(m: string, a?: object): Promise<never>; on(e: string, f: (x: never) => void): void }>;
	browser(): { version(): string } | null;
}

export const need = (k: string): string => process.env[k] ?? (() => { throw new Error(`set ${k}`); })();
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Chrome {
	readonly ctx: Context;
	readonly profile: string;
	readonly console: string[] = [];
	/** How often the browser asked if a page can go. */
	asked = 0;
	/** The answer of the user to that: stay. */
	stays = false;
	/** The user needs this long (ms) to read the question and to answer. */
	thinks = 1000;
	#mark: string;

	private constructor(ctx: Context, profile: string, mark: string) {
		this.ctx = ctx;
		this.profile = profile;
		this.#mark = mark;
	}

	static async launch(profile: string, o: { headless?: boolean; args?: string[]; exe?: string; ignore?: string[]; csp?: boolean } = {}): Promise<Chrome> {
		const { chromium } = createRequire(import.meta.url)(join(need("NODE_PATH_DIR"), "playwright-core")) as { chromium: { launchPersistentContext(d: string, o: object): Promise<Context> } };
		mkdirSync(profile, { recursive: true });
		for (const n of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) rmSync(join(profile, n), { force: true });
		// The mark finds the processes of this browser again.
		const mark = `--bunix-test=${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
		const ctx = await chromium.launchPersistentContext(profile, {
			executablePath: o.exe ?? need("CHROME"), headless: o.headless ?? true, args: [...(process.platform === "linux" ? ["--no-sandbox"] : []), mark, ...(o.args ?? [])], viewport: { width: 1000, height: 700 },
			// waitForFunction() of playwright needs eval(), and the page forbids it. `csp`: a test that wants the page as it is.
			bypassCSP: !o.csp,
			// Playwright turns these off for tests, but the page depends on them.
			ignoreDefaultArgs: ["--disable-back-forward-cache", "--disable-renderer-backgrounding", ...(o.ignore ?? [])], env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "disabled:" },
		});
		const c = new Chrome(ctx, profile, mark);
		const watch = (p: Page) => {
			p.on("console", (m: { type(): string; text(): string }) => c.console.push(`${m.type()}: ${m.text()}`));
			// "Leave the site?" A person needs at least a second to read that. The page saves Linux in this time.
			p.on("dialog", (d: { accept(): Promise<void>; dismiss(): Promise<void> }) => {
				c.asked++;
				if (c.stays) return void d.dismiss().catch(() => {});
				setTimeout(() => void d.accept().catch(() => {}), c.thinks);
			});
			p.on("pageerror", (e: Error) => c.console.push(`error: ${e.stack ?? e}`));
		};
		ctx.pages().forEach(watch);
		(ctx as unknown as { on(e: string, f: (p: Page) => void): void }).on("page", watch);
		return c;
	}

	/** All processes of this browser, with their type ("" for the main one) and their own memory in MiB: anonymous pages on Linux, the private working set on Windows. */
	processes(): { pid: number; type: string; own: number }[] {
		const all: { pid: number; ppid: number; cmd: string; mib?: number; at?: number }[] = process.platform === "win32" ? windowsProcesses() : [];
		if (process.platform !== "win32") for (const d of readdirSync("/proc")) {
			if (!/^\d+$/.test(d)) continue;
			try {
				const cmd = readFileSync(`/proc/${d}/cmdline`, "latin1"), stat = readFileSync(`/proc/${d}/stat`, "latin1");
				if (cmd) all.push({ pid: Number(d), ppid: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]), cmd });
			} catch {}
		}
		const mine = new Set(all.filter((p) => p.cmd.includes(this.#mark)).map((p) => p.pid));
		// Windows gives the number of a process that ended to another one. So a child must be younger than its parent: else it is a browser
		// of the person at this PC, whose parent ended long ago.
		const born = new Map(all.map((p) => [p.pid, p.at ?? 0]));
		for (let more = true; more;) {
			more = false;
			for (const p of all) if (!mine.has(p.pid) && mine.has(p.ppid) && (p.at ?? 0) >= born.get(p.ppid)!) more = !!mine.add(p.pid);
		}
		return all.filter((p) => mine.has(p.pid)).map(({ pid, cmd, mib }) => {
			let own = mib ?? 0;
			if (mib === undefined) try {
				// Not PSS and not the cgroup: the user-mode kernel of the test machine leaves anonymous pages out of both.
				own = Number(/^RssAnon:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024;
			} catch {}
			return { pid, type: /--type=([a-z-]+)/.exec(cmd)?.[1] ?? "", own };
		});
	}

	/** Kill the page's process (the largest renderer), or the whole browser. */
	kill(what: "tab" | "browser"): void {
		const all = this.processes();
		const list = what === "browser" ? all : all.filter((p) => p.type === "renderer").sort((a, b) => b.own - a.own).slice(0, 1);
		for (const p of list) try { process.kill(p.pid, "SIGKILL"); } catch {}
	}

	async gone(ms = 10_000): Promise<void> {
		for (const end = Date.now() + ms; Date.now() < end && this.processes().length;) await sleep(process.platform === "win32" ? 250 : 25);
	}

	/** End the browser as a user does. */
	async close(): Promise<void> {
		await Promise.race([this.ctx.close().catch(() => {}), sleep(15_000)]);
		await this.gone(5000);
		if (this.processes().length) this.kill("browser");
		await this.gone();
	}
}

/** The processes of Windows, with their private working set. */
function windowsProcesses(): { pid: number; ppid: number; cmd: string; mib: number; at: number }[] {
	const script = `$m = @{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $m[[int]$_.IDProcess] = $_.WorkingSetPrivate };
Get-CimInstance Win32_Process -Filter "Name like '%chrome%' or Name like '%edge%' or Name like '%brave%'" | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; cmd = [string]$_.CommandLine; at = $_.CreationDate.Ticks / 10000; mib = $m[[int]$_.ProcessId] / 1MB } } | ConvertTo-Json -Compress`;
	const out = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
	return out ? [JSON.parse(out)].flat() as { pid: number; ppid: number; cmd: string; mib: number; at: number }[] : [];
}

/** Free space and type of the file system under the profiles: a tmpfs counts as RAM. */
export function workDir(name: string): string {
	const root = need("TEST_WORK");
	mkdirSync(root, { recursive: true });
	if (process.platform === "linux" && /\btmpfs\b/.test(execFileSync("df", ["-T", root], { encoding: "utf8" }))) throw new Error(`${root} is on a tmpfs`);
	return join(root, name);
}

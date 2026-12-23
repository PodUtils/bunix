// SPDX-License-Identifier: 0BSD
// Chromium or Edge on Windows for desk.ts, with the parts of mem/test/browser.ts
// that it uses. The memory is the private working set of all processes of this
// browser: what they take from the RAM of the PC and share with nobody.

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import type { Browser, Page } from "../../mem/test/browser.ts";

type Context = Browser["ctx"];
interface Row {
	pid: number;
	type: string;
	mib: number;
}

const powershell = (script: string) => execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 1 << 24 });

export class WinBrowser {
	readonly ctx: Context;
	#dir: string;

	private constructor(ctx: Context, dir: string) {
		this.ctx = ctx;
		this.#dir = dir;
	}

	static async launch(profile: string, { args = [] as string[] } = {}): Promise<WinBrowser> {
		const need = (k: string) => process.env[k] ?? (() => { throw new Error(`set ${k}`); })();
		const { chromium } = createRequire(import.meta.url)(need("PLAYWRIGHT")) as { chromium: { launchPersistentContext(d: string, o: object): Promise<Context> } };
		const dir = `${need("WORK")}/${profile}`;
		mkdirSync(dir, { recursive: true });
		return new WinBrowser(await chromium.launchPersistentContext(dir, { executablePath: need("CHROME"), headless: process.env.HEADED !== "1", args, viewport: { width: 1000, height: 700 } }), profile);
	}

	/** The processes whose command line has the directory of this profile, and their children. */
	rows(): Row[] {
		const out = powershell(`$all = Get-CimInstance Win32_Process; $top = $all | Where-Object { $_.CommandLine -like '*user-data-dir=*${this.#dir}*' -and $_.CommandLine -notlike '*--type=*' };
			$ids = @($top.ProcessId); do { $n = $ids.Count; $ids = @($all | Where-Object { $ids -contains $_.ProcessId -or $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) } while ($ids.Count -gt $n);
			$ws = @{}; Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | ForEach-Object { $ws[[int]$_.IDProcess] = $_.WorkingSetPrivate };
			$all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { $t = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }; "$($_.ProcessId) $t $($ws[[int]$_.ProcessId])" }`);
		return out.split(/\r?\n/).filter(Boolean).map((l) => {
			const [pid, type, bytes] = l.split(" ");
			return { pid: Number(pid), type: type!, mib: Number(bytes) / 1048576 };
		});
	}

	memory(): { tab: number; all: number } {
		const r = this.rows();
		return { tab: Math.max(0, ...r.filter((x) => x.type === "renderer").map((x) => x.mib)), all: r.reduce((n, x) => n + x.mib, 0) };
	}

	/** End the processes of this browser only. */
	kill(what: "renderer" | "browser"): void {
		const r = this.rows().filter((x) => what === "browser" || x.type === "renderer").sort((a, b) => b.mib - a.mib);
		for (const x of what === "browser" ? r : r.slice(0, 1)) try { process.kill(x.pid, "SIGKILL"); } catch {}
	}

	async close(): Promise<void> {
		await this.ctx.close().catch(() => {});
	}
}
export type { Page };

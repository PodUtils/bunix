// SPDX-License-Identifier: 0BSD
// Starts and kills a Chromium with its own profile. It uses no driver: the
// page finds its work itself, from the address and from the test server.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const CHROME = process.env.CHROME ?? "chromium";

export class Chrome {
	readonly profile: string;
	readonly child: ChildProcess;
	log = "";
	#tmp: string;

	constructor(profile: string, url: string, args: string[] = [], binary = CHROME) {
		this.profile = profile;
		mkdirSync(profile, { recursive: true });
		// A short path: the browser makes a socket there, and the name of a socket has at most 108 bytes.
		this.#tmp = mkdtempSync(join(tmpdir(), "c-"));
		// A profile that a killed browser left has the lock of that browser.
		for (const n of ["SingletonLock", "SingletonCookie", "SingletonSocket", "DevToolsActivePort"]) rmSync(join(profile, n), { force: true });
		this.child = spawn(binary, [
			`--user-data-dir=${profile}`, "--headless=new", "--no-sandbox", "--no-first-run", "--disable-gpu", "--disable-dev-shm-usage",
			"--disable-component-update", "--disable-background-networking", "--disable-sync", "--no-default-browser-check", "--password-store=basic",
			"--remote-debugging-port=0", ...args, url,
		], { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TMPDIR: this.#tmp } });
		this.child.stderr!.on("data", (b) => { this.log = (this.log + b).slice(-4000); });
	}

	get alive(): boolean {
		return this.child.exitCode === null && this.child.signalCode === null;
	}

	/** Stop all processes of this browser at once, as a crash does. */
	async kill(): Promise<void> {
		const gone = this.alive ? new Promise((r) => this.child.once("exit", r)) : null;
		try {
			process.kill(-this.child.pid!, "SIGKILL");
		} catch {}
		await gone;
		// The other processes of the group have the files open until they end.
		while (this.#processes().length) await sleep(5);
		rmSync(this.#tmp, { recursive: true, force: true });
	}

	/** End the browser as a user does. */
	async close(): Promise<void> {
		if (!this.alive) return;
		const gone = new Promise((r) => this.child.once("exit", r));
		this.child.kill("SIGTERM");
		await Promise.race([gone, sleep(8000)]);
		await this.kill();
	}

	/** Process numbers of this browser, all or of one type. */
	#processes(type?: string): number[] {
		const out: number[] = [];
		for (const n of readdirSync("/proc")) {
			if (!/^\d+$/.test(n)) continue;
			try {
				const stat = readFileSync(`/proc/${n}/stat`, "latin1"), rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
				if (Number(rest[2]) !== this.child.pid || rest[0] === "Z") continue;
				if (type && !readFileSync(`/proc/${n}/cmdline`, "latin1").includes(`--type=${type}`)) continue;
				out.push(Number(n));
			} catch {}
		}
		return out;
	}

	/** Send one command of the DevTools protocol to a page. The connection stays open: some settings end with it. */
	async command(pageUrl: string, method: string, params: object): Promise<void> {
		const port = readFileSync(join(this.profile, "DevToolsActivePort"), "utf8").split("\n")[0];
		const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; url: string; webSocketDebuggerUrl: string }[];
		const ws = new WebSocket(list.find((t) => t.type === "page" && t.url === pageUrl)!.webSocketDebuggerUrl);
		await new Promise((done, fail) => {
			ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
			ws.onmessage = (m) => {
				const r = JSON.parse(String(m.data)) as { id?: number; error?: { message: string } };
				if (r.id === 1) r.error ? fail(new Error(r.error.message)) : done(null);
			};
			ws.onerror = () => fail(new Error("no connection to the page"));
		});
	}

	/** Bytes that all processes of the browser sent to the medium, and the memory of its largest renderer, in bytes. */
	usage(): { written: number; memory: number } {
		const sum = (list: number[], file: string, key: RegExp) => list.map((p) => {
			try {
				return Number(key.exec(readFileSync(`/proc/${p}/${file}`, "latin1"))?.[1] ?? 0);
			} catch {
				return 0;
			}
		});
		return {
			written: sum(this.#processes(), "io", /^write_bytes: (\d+)/m).reduce((a, b) => a + b, 0),
			memory: Math.max(0, ...sum(this.#processes("renderer"), "smaps_rollup", /^Pss_Anon:\s+(\d+)/m)) * 1024,
		};
	}

	/** Kill the renderer processes: each tab ends, the browser stays. */
	killTabs(): number {
		const list = this.#processes("renderer");
		for (const p of list) {
			try {
				process.kill(p, "SIGKILL");
			} catch {}
		}
		return list.length;
	}

	/** Open a new tab. */
	async open(url: string): Promise<void> {
		for (let i = 0; i < 200; i++) {
			try {
				const port = readFileSync(join(this.profile, "DevToolsActivePort"), "utf8").split("\n")[0];
				const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
				if (r.ok) return;
			} catch {}
			await sleep(25);
		}
		throw new Error("no new tab");
	}
}

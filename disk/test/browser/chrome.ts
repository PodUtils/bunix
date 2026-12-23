// SPDX-License-Identifier: 0BSD
// Starts and kills a Chromium with its own profile. It uses no driver: the
// page finds its work itself, from the address and from the test server.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINDOWS, processesOf, type Process } from "./processes.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const CHROME = process.env.CHROME ?? "chromium";

/** Stop a process of ours at once (on Linux also a group), if it is there. */
function end(pid: number): void {
	try {
		process.kill(pid, "SIGKILL");
	} catch {}
}

/** Send one command of the DevTools protocol, and give its result. */
async function ask(address: string, method: string, params: object, close = false): Promise<unknown> {
	const ws = new WebSocket(address);
	try {
		return await new Promise((done, fail) => {
			ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
			ws.onmessage = (m) => {
				const r = JSON.parse(String(m.data)) as { id?: number; result?: unknown; error?: { message: string } };
				if (r.id === 1) r.error ? fail(new Error(r.error.message)) : done(r.result);
			};
			ws.onerror = () => fail(new Error(`no connection for ${method}`));
		});
	} finally {
		if (close) ws.close();
	}
}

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
			`--user-data-dir=${profile}`, "--headless=new", ...(WINDOWS ? [] : ["--no-sandbox"]), "--no-first-run", "--disable-gpu", "--disable-dev-shm-usage",
			"--disable-component-update", "--disable-background-networking", "--disable-sync", "--no-default-browser-check", "--password-store=basic",
			"--remote-debugging-port=0", ...args, url,
		], { detached: !WINDOWS, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TMPDIR: this.#tmp } });
		this.child.stderr!.on("data", (b) => { this.log = (this.log + b).slice(-4000); });
	}

	get alive(): boolean {
		return this.child.exitCode === null && this.child.signalCode === null;
	}

	/** Stop all processes of this browser at once, as a crash does. */
	async kill(): Promise<void> {
		const gone = this.alive ? new Promise((r) => this.child.once("exit", r)) : null;
		// Windows has no groups. There the browser goes first, and then what is left of its children.
		end(WINDOWS ? this.child.pid! : -this.child.pid!);
		await gone;
		// The other processes have the files open until they end.
		for (let list; (list = await this.#processes()).length;) {
			if (WINDOWS) for (const p of list) end(p.pid);
			await sleep(5);
		}
		rmSync(this.#tmp, { recursive: true, force: true, maxRetries: 5 });
	}

	/** End the browser as a user does. */
	async close(): Promise<void> {
		if (!this.alive) return;
		const gone = new Promise((r) => this.child.once("exit", r));
		this.child.kill("SIGTERM");
		await Promise.race([gone, sleep(8000)]);
		await this.kill();
	}

	#processes(): Promise<Process[]> {
		return processesOf(this.child.pid!, this.profile);
	}

	/** Address of the DevTools. */
	get #tools(): string {
		return `127.0.0.1:${readFileSync(join(this.profile, "DevToolsActivePort"), "utf8").split("\n")[0]}`;
	}

	/** Send one command of the DevTools protocol to a page. The connection stays open: some settings end with it. */
	async command(pageUrl: string, method: string, params: object): Promise<void> {
		const list = await (await fetch(`http://${this.#tools}/json/list`)).json() as { type: string; url: string; webSocketDebuggerUrl: string }[];
		await ask(list.find((t) => t.type === "page" && t.url === pageUrl)!.webSocketDebuggerUrl, method, params);
	}

	/** Bytes that all processes of the browser sent to the medium, and the memory of its largest renderer, in bytes. */
	async usage(): Promise<{ written: number; memory: number }> {
		const list = await this.#processes();
		return {
			written: list.reduce((n, p) => n + p.written, 0),
			memory: Math.max(0, ...list.filter((p) => p.type === "renderer").map((p) => p.memory)),
		};
	}

	/** Kill the renderer processes: each tab ends, the browser stays. */
	async killTabs(): Promise<number> {
		let list: number[];
		if (WINDOWS) {
			// The list of the system takes a second there, so the browser gives it.
			const { webSocketDebuggerUrl } = await (await fetch(`http://${this.#tools}/json/version`)).json() as { webSocketDebuggerUrl: string };
			const r = await ask(webSocketDebuggerUrl, "SystemInfo.getProcessInfo", {}, true) as { processInfo: { type: string; id: number }[] };
			list = r.processInfo.filter((p) => p.type === "renderer").map((p) => p.id);
		} else list = (await this.#processes()).filter((p) => p.type === "renderer").map((p) => p.pid);
		for (const p of list) end(p);
		return list.length;
	}

	/** Open a new tab. */
	async open(url: string): Promise<void> {
		for (let i = 0; i < 200; i++) {
			try {
				const r = await fetch(`http://${this.#tools}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
				if (r.ok) return;
			} catch {}
			await sleep(25);
		}
		throw new Error("no new tab");
	}
}

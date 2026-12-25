// SPDX-License-Identifier: 0BSD
// The site under test: its server, a browser, and the words of a test for
// what a user does. The tests read the machine through globalThis.bunix, but
// they start, stop and type as a user does.

import { own } from "../../mem/test/leftovers.ts";
import { readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import type { System, Release } from "../src/release.ts";
import type { Site } from "../src/site.ts";
import { listen, siteServer, type Options } from "../serve.ts";
import { Chrome, need, sleep, workDir, type Page } from "./chrome.ts";

export interface Ran {
	stdout: string;
	stderr: string;
	exitCode: number | null;
	signal?: string | null;
}

export interface Report {
	view: string;
	state: string | null;
	how: string | null;
	why: { code: string; detail: string } | null;
	readyMs: number;
	bar: string;
	log: string[];
}

/** Why a Linux did not go on from its saved memory, for a person who reads the log. The detail of the page has the two values. */
const REFUSED: Record<string, string> = {
	"snapshot-none": "there is no saved memory", "snapshot-unwanted": "this start wanted a new one: Linux was turned off, or the page asked for it",
	"snapshot-damaged": "the saved memory is damaged", "snapshot-old": "the disk was written after the memory was saved", "snapshot-other-disk": "the saved memory belongs to other disks",
	"snapshot-other-kernel": "another kernel saved it", "snapshot-other-abi": "another version of the page or other layers saved it",
	"snapshot-other-cpus": "it was saved with another number of CPUs", "snapshot-other-memory": "it was saved with another size of memory",
};
/** The machines that this test has seen at work. */
const known = new Set<string>();

export class TestSite {
	readonly dir = need("OUT");
	readonly site: Site;
	server!: Server;
	port = 0;
	/** Bytes that the server sent, for each path. */
	sent = new Map<string, number>();
	/** Paths of all requests. */
	asked: string[] = [];
	/** Refuse all requests: no network. */
	down = false;
	/** Answer 503 for these paths. */
	refuse: (path: string) => boolean = () => false;
	options: Options;

	constructor(o: Options = {}) {
		this.options = o;
		this.site = JSON.parse(readFileSync(join(this.dir, "site.json"), "utf8")) as Site;
	}

	/** The release of the site now. */
	get release(): Release {
		const { release } = JSON.parse(readFileSync(join(this.dir, "site.json"), "utf8")) as Site;
		return JSON.parse(readFileSync(join(this.dir, `c/${release}/release.json`), "utf8")) as Release;
	}
	get main(): System {
		return this.release.systems[this.release.system]!;
	}
	/** Bytes that the server sent of one part. */
	sentOf(digest: string): number {
		return [...this.sent].filter(([p]) => p.startsWith(`/c/${digest}/`)).reduce((n, [, b]) => n + b, 0);
	}

	async start(port = 0): Promise<this> {
		this.server = siteServer(this.dir, {
			...this.options,
			first: (req, res, path) => {
				if (this.down) return !!req.socket.destroy();
				this.asked.push(path);
				if (this.refuse(path)) return !!res.writeHead(503).end();
				return this.options.first?.(req, res, path) ?? false;
			},
			onSent: (path, n) => this.sent.set(path, (this.sent.get(path) ?? 0) + n),
		});
		this.port = await listen(this.server, port);
		return this;
	}

	get url(): string {
		return `http://localhost:${this.port}/`;
	}

	get bytes(): number {
		return [...this.sent.values()].reduce((a, b) => a + b, 0);
	}

	forget(): void {
		this.sent.clear();
		this.asked = [];
	}

	async stop(): Promise<void> {
		this.server.closeAllConnections();
		await new Promise((r) => this.server.close(r));
	}
}

/** One page of the site in a browser. */
/** A site that a tab opens: one of a test, or one that is public. */
export interface Address {
	readonly url: string;
}

export class Tab {
	readonly p: Page;
	readonly s: Address;
	constructor(p: Page, s: Address) {
		this.p = p;
		this.s = s;
	}

	static async open(b: Chrome, s: Address, init = ""): Promise<Tab> {
		const p = b.ctx.pages().find((x) => (x as unknown as { url(): string }).url() === "about:blank") ?? await b.ctx.newPage();
		if (init) await p.addInitScript(init);
		const t = new Tab(p, s);
		await p.goto(s.url);
		return t;
	}

	view(): Promise<string> {
		return this.p.evaluate("document.body.dataset.view");
	}

	/** Wait until this is true in the page. Not with waitForFunction(): that needs eval(), and a tab that the browser itself brings back has the rules of the page. */
	async waitFor(expr: string, timeout = 60_000): Promise<void> {
		for (const end = Date.now() + timeout; ; await sleep(50)) {
			// The page can load again in the middle.
			if (await this.p.evaluate(`!!(${expr})`).catch(() => false)) return;
			if (Date.now() > end) throw new Error(`waited ${timeout} ms for: ${expr}`);
		}
	}

	/** Make the first machine of this browser, without the questions of setup. */
	async make(): Promise<void> {
		await this.waitView("setup");
		await this.p.evaluate("void bunix.first()");
	}

	async waitView(v: string, timeout = 60_000): Promise<void> {
		await this.waitFor(`[${JSON.stringify(v)}, 'problem'].includes(document.body.dataset.view)`, timeout);
		const now = await this.view();
		if (now !== v) throw new Error(`the page shows "${now}", not "${v}": ${await this.p.textContent("#problem")}`);
	}

	/** Wait until Linux runs, in a case where it may start anew. `why` is one sentence for the reader. */
	mayStartAnew(why: string, timeout?: number): Promise<Report> {
		return this.waitRunning(timeout, why);
	}

	/** Wait until Linux stands still and its save has all of it. Who ends the browser hard before that is not a user who comes back later. */
	parked(): Promise<void> {
		return this.waitFor("bunix.session?.machine?.state === 'parked'", 90_000);
	}

	/**
	 * Wait until Linux runs. One that this test has seen before must have gone
	 * on from its saved memory: a user who comes back finds the programs open.
	 * `anew`: see mayStartAnew().
	 */
	async waitRunning(timeout = 120_000, anew = ""): Promise<Report> {
		try {
			await this.waitFor("document.body.dataset.view === 'problem' || document.body.dataset.view === 'machine' && bunix.session?.state === 'running'", timeout);
		} catch (e) {
			throw new Error(`${(e as Error).message}\n${JSON.stringify(await this.report(), null, 1)}`);
		}
		const r = await this.report();
		if (r.view !== "machine") throw new Error(`the page shows a problem: ${await this.p.textContent("#problem")}`);
		// Each start is looked at one time: the machine object is a new one then.
		const id = await this.p.evaluate("((m) => m && !m.seenByTest ? (m.seenByTest = true, bunix.session.record.id) : null)(bunix.session.machine)") as string | null;
		if (id && known.has(id) && r.how === "booted" && !anew) {
			throw new Error(`Linux started anew and did not go on from its saved memory: ${REFUSED[r.why?.code ?? ""] ?? "the page gave no reason"} (${r.why?.code}: ${r.why?.detail || "no detail"})\n${r.log.slice(-12).join("\n")}`);
		}
		if (id) known.add(id);
		return r;
	}

	report(): Promise<Report> {
		return this.p.evaluate(`({ view: document.body.dataset.view, state: bunix.session?.state ?? null, how: bunix.session?.how ?? null, why: bunix.session?.why ?? null,
			readyMs: bunix.session?.readyMs ?? 0, bar: document.getElementById("bar").innerText, log: bunix.log })`);
	}

	/** Run a script as root in the guest, by the host's own way. */
	sh(script: string, user = "root", timeout = 120_000): Promise<Ran> {
		// Not each system has bash.
		return this.exec("/bin/sh", ["-c", 'exec "$(command -v bash || echo sh)" -c "$1"', "sh", script], user, timeout);
	}

	exec(file: string, args: string[], user = "root", timeout = 120_000): Promise<Ran> {
		return this.p.evaluate(async ([file, args, user, timeout]) => {
			const m = (globalThis as never as { bunix: { session: { machine: { ready: Promise<void>; exec(x: object): Promise<Ran> } } } }).bunix.session.machine;
			await m.ready;
			return m.exec({ file, args: [...args], user, timeout });
		}, [file, args, user, timeout] as const);
	}

	async must(script: string, user?: string, timeout?: number): Promise<string> {
		const r = await this.sh(script, user, timeout);
		if (r.exitCode !== 0) throw new Error(`exit ${r.exitCode ?? r.signal}: ${script}\n${r.stdout.slice(-1500)}${r.stderr.slice(-1500)}`);
		return r.stdout.trim();
	}

	/** The text on the terminal. */
	text(): Promise<string> {
		return this.p.evaluate(`(() => { const b = bunix.screen?.term.buffer.active; let t = ""; for (let i = 0; b && i < b.length; i++) t += (b.getLine(i)?.translateToString(true) ?? "") + "\\n"; return t.trimEnd(); })()`);
	}

	async waitText(re: RegExp, timeout = 90_000): Promise<string> {
		for (const end = Date.now() + timeout; ;) {
			const t = await this.text();
			if (re.test(t)) return t;
			if (Date.now() > end) throw new Error(`the terminal does not show ${re}. It shows:\n${t.slice(-1500)}`);
			await sleep(50);
		}
	}

	/** Type into the terminal as a user. */
	async type(line: string): Promise<void> {
		// While the machine sleeps, a cover is over the terminal, and a click on it wakes the machine.
		await this.p.click(await this.p.evaluate("document.getElementById('cover').hidden") ? "#term" : "#cover");
		await this.p.keyboard.type(line);
		await this.p.keyboard.press("Enter");
	}
}

/** The prompt of the shell of the user. */
export const PROMPT = /user@[\w-]+:~\$ ?$/;

/** A new profile, or the one that a test left. */
export function profile(name: string, fresh = true): string {
	// Two runs of one test must not share a profile.
	const dir = workDir(`${name}-${process.pid}`);
	own(dir);
	if (fresh) rmSync(dir, { recursive: true, force: true });
	return dir;
}

export { Chrome, sleep };

/** The page of the next visit. After a crash Edge brings the old tabs back by itself, and then the user has the machine there. */
export async function visit(b: Chrome, s: Address): Promise<Tab> {
	for (const end = Date.now() + (process.platform === "win32" ? 1500 : 0); Date.now() < end; await sleep(50)) {
		const p = b.ctx.pages().find((x) => (x as unknown as { url(): string }).url().startsWith(s.url));
		if (p) return new Tab(p, s);
	}
	return Tab.open(b, s);
}

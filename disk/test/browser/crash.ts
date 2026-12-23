// SPDX-License-Identifier: 0BSD
// T1 and T2: a real Chromium writes to a disk in OPFS, and this program kills
// the tab or the whole browser at a random time, then checks the content
// after a new start. Each job has its own profile with some kills one after
// the other.
//
//   CHROME=/path/to/chrome node disk/test/browser/crash.ts --mode tab|browser
//     [--kills 100] [--jobs 2] [--disk seglog|opfs] [--seed N] [--dir DIR] [--verbose]
//   --disk opfs is the OpfsDisk of unkernel (set UNKERNEL to its checkout).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { History } from "../history.ts";
import { Follower } from "../load.ts";
import { random } from "../random.ts";
import { Chrome } from "./chrome.ts";
import type { Place } from "../../src/place.ts";
import { serve } from "./server.ts";

export interface Setup {
	disk: "seglog" | "opfs";
	size: number;
	segment: number;
	batch: number;
	ckptBytes: number;
	syncNames: boolean;
	/** Flushes run in a different worker: on a slow medium, never, or always. */
	flushWorker: boolean | "always";
	/** Make the disk; without it, a disk that is not there is an error. */
	create?: boolean;
	/** Where the disk is (place.ts). The disk of unkernel is always in the root of the origin. */
	place: Place;
}

/** Changes that a session can have made after the newest one that is visible: discards show only as zeros. */
const HIDDEN = 64;

/** One disk through its sessions. */
export class Case {
	readonly setup: Setup;
	readonly h: History;
	follower: Follower;
	seed: number;
	/** The newest change that a completed flush covers. */
	acked = 0;
	flushes = 0;
	/** Emptied segments and checkpoints: all complete sessions, and this one. */
	readonly work = { reclaimed: 0, checkpoints: 0, pool: 0 };
	#now = { reclaimed: 0, checkpoints: 0 };
	error: string | null = null;
	/** The disk was there one time. From then on it must be there: no session makes a new one. */
	made = false;
	openMs: number[] = [];
	/** Called when the session writes, or when it failed. */
	onReady: () => void = () => {};

	constructor(setup: Setup, seed: number) {
		this.setup = setup;
		this.h = new History(setup.size / 4096);
		this.seed = seed;
		this.follower = new Follower(this.h, seed);
	}

	fail(msg: string): void {
		this.error ??= msg;
		this.onReady();
	}

	/** Compare the content with the history; then the next session can start. */
	check(found: Uint32Array): string | null {
		let last = this.acked;
		for (const op of found) if (op !== 0xffffffff && op > last) last = op;
		this.follower.to(last + (last > this.first ? HIDDEN : 0));
		this.h.flushed = this.acked;
		return this.h.check(found, this.setup.disk === "seglog");
	}

	/** The number before the first change of this session. */
	first = 0;

	next(): { op: number; seed: number } {
		this.work.reclaimed += this.#now.reclaimed;
		this.work.checkpoints += this.#now.checkpoints;
		this.#now = { reclaimed: 0, checkpoints: 0 };
		// Numbers of lost changes are never used again.
		this.first = this.h.op = Math.ceil((this.h.op + 1) / 1e6) * 1e6;
		this.follower = new Follower(this.h, ++this.seed);
		return { op: this.first, seed: this.seed };
	}

	handle(path: string, query: URLSearchParams, body: Buffer): unknown {
		if (path === "setup") {
			this.started = true;
			return { ...this.setup, create: !this.made } satisfies Setup;
		}
		if (path === "ack") {
			this.acked = Number(query.get("op"));
			this.flushes++;
			this.#now = { reclaimed: Number(query.get("reclaimed")), checkpoints: Number(query.get("checkpoints")) };
			this.work.pool = Number(query.get("pool"));
		} else if (path === "state") {
			const bad = this.check(new Uint32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.length)));
			if (bad) this.fail(bad);
			return bad ? null : this.next();
		} else if (path === "ready") {
			this.openMs.push(Number(body.toString()));
			this.made = true;
			this.onReady();
		} else this.fail(`${path}: ${body.toString().slice(0, 1500)}`);
		return null;
	}

	/** The code of this session runs in the browser. */
	started = false;

	/** Resolves when the session writes. */
	ready(ms = 60000): Promise<void> {
		this.started = false;
		return new Promise((done) => {
			const t = setTimeout(() => this.fail(`no answer in ${ms} ms`), ms);
			this.onReady = () => {
				clearTimeout(t);
				this.onReady = () => {};
				done();
			};
		});
	}
}

export const SETUP: Setup = { disk: "seglog", size: 32 * 1048576, segment: 1048576, batch: 8, ckptBytes: 2097152, syncNames: true, flushWorker: true, place: "bucket" };
export const setupFor = (disk: string): Setup => ({ ...SETUP, disk: disk as Setup["disk"], place: disk === "opfs" ? "origin" : "bucket" });

async function main(): Promise<void> {
	const { values: v } = parseArgs({ options: {
		mode: { type: "string", default: "browser" }, kills: { type: "string", default: "100" }, jobs: { type: "string", default: "2" },
		disk: { type: "string", default: "seglog" }, seed: { type: "string", default: "1" }, dir: { type: "string" }, chain: { type: "string", default: "10" }, verbose: { type: "boolean" },
	} });
	/** With --verbose, a line before and after each kill: it says what the last thing was if the host stops. */
	const say = (text: string) => { if (v.verbose) console.log(`${new Date().toISOString()} ${text}`); };
	const kills = Number(v.kills), chain = Number(v.chain), cases = new Map<string, Case>(), t = performance.now();
	const { server, origin } = await serve((path, query, body) => cases.get(query.get("id")!)?.handle(path, query, body));
	const root = v.dir ?? mkdtempSync(join(tmpdir(), "web-disk-")), all = { kills: 0, flushes: 0, tabs: 0, deadPages: 0, reclaimed: 0, checkpoints: 0, pool: 0 }, errors: string[] = [], openMs: number[] = [];
	let next = 0;
	await Promise.all(Array.from({ length: Number(v.jobs) }, async () => {
		while (next * chain < kills) {
			const n = next++, id = String(n), seed = Number(v.seed) + n * 1000, r = random(seed), c = new Case({ ...setupFor(v.disk!), flushWorker: n % 2 ? true : "always" }, seed);
			cases.set(id, c);
			const profile = join(root, `profile-${n}`), url = `${origin}/page?worker=test/browser/crash-worker.ts&id=${id}`;
			let wait = c.ready(), b = new Chrome(profile, url);
			for (let k = 0; ; k++) {
				await wait;
				if (c.error || k === chain || k + n * chain === kills) break;
				// Most sessions end after a short time, when the disk has just started.
				await new Promise((done) => setTimeout(done, 20 + (r() < 0.5 ? 300 : 2500) * r()));
				if (c.error) break;
				all.kills++;
				say(`kill ${all.kills} (${v.mode}, disk ${n}) begins; flushes until now: ${c.flushes}, the newest covers change ${c.acked}`);
				if (v.mode === "tab") {
					const n = await b.killTabs();
					all.tabs += n;
					wait = c.ready();
					await b.open(url);
					// The browser can put the new tab in a process that this test has ended just now. Then none of our code runs, and
					// the page does not even answer the DevTools. It is not a result of the disk: count it, and open one more tab.
					const late = setTimeout(() => {
						if (c.started || c.error) return;
						all.deadPages++;
						b.open(url).catch((e) => c.fail(String(e)));
					}, 10000);
					wait = wait.finally(() => clearTimeout(late));
				} else {
					await b.kill();
					wait = c.ready();
					b = new Chrome(profile, url);
				}
				say(`kill ${all.kills} is done`);
			}
			if (c.error) errors.push(`seed ${seed}, session ${c.openMs.length}: ${c.error}\n${b.log.split("\n").slice(-4).join("\n")}`);
			all.flushes += c.flushes;
			all.reclaimed += c.work.reclaimed;
			all.checkpoints += c.work.checkpoints;
			all.pool = Math.max(all.pool, c.work.pool);
			openMs.push(...c.openMs.slice(1));
			await b.kill();
			rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
		}
	}));
	server.close();
	server.closeAllConnections();
	if (!v.dir) rmSync(root, { recursive: true, force: true });
	for (const e of errors.slice(0, 5)) console.log(e);
	openMs.sort((a, b) => a - b);
	const at = (p: number) => openMs[Math.floor((openMs.length - 1) * p)];
	console.log(JSON.stringify({ mode: v.mode, disk: v.disk, ...all, failed: errors.length, openMsMedian: at(0.5), openMsMax: at(1), seconds: Math.round((performance.now() - t) / 1000) }));
	process.exitCode = errors.length ? 1 : 0;
}

if (import.meta.main) await main();

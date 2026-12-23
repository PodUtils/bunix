// SPDX-License-Identifier: 0BSD
// What browser tests leave in their work directory: one profile has some
// hundred MB. A test that passed removes its own at once. Of the tests that
// failed, or that somebody ended, only the newest three stay for a look.
// Each profile gets a mark beside it, and nothing without a mark ever goes.

import { readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** NAME-PID, and what a test puts beside it: NAME-PID-2, NAME-PID.img, NAME-PID-whole.bunix. */
const OURS = /^([a-z][a-z0-9-]*?-(\d+))(?:[-.].*)?$/;
const KEEP = 3, MARK = ".profile";
/** A box with its own process numbers can share the directory: what changed in this time belongs to a test that runs. */
const QUIET_MS = 15 * 60_000;

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** The last change in a file, or in the first two levels of a profile. */
function changed(path: string, depth = 2): number {
	try {
		const s = statSync(path);
		return Math.max(s.mtimeMs, ...(s.isDirectory() && depth ? readdirSync(path).map((n) => changed(join(path, n), depth - 1)) : []));
	} catch {
		return 0;
	}
}

const remove = (path: string) => {
	try {
		rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	} catch (e) {
		console.log(`${basename(path)} stays: ${(e as Error).message}`);
	}
};

/** Remove the profile `path`, and all files beside it that belong to it. */
export function drop(path: string): void {
	const root = dirname(path), run = OURS.exec(basename(path))?.[1];
	if (!run) throw new Error(`${path} is not the profile of a test`);
	for (const n of readdirSync(root)) if (OURS.exec(n)?.[1] === run) remove(join(root, n));
}

/** Remove what ended tests left in `root`, except for the newest ones. */
export function prune(root: string, keep = KEEP, now = Date.now()): void {
	const runs = new Map<string, { names: string[]; at: number }>();
	for (const n of readdirSync(root)) {
		const m = OURS.exec(n);
		if (!m || alive(Number(m[2]))) continue;
		const r = runs.get(m[1]!) ?? { names: [], at: 0 };
		r.names.push(n);
		r.at = Math.max(r.at, changed(join(root, n)));
		runs.set(m[1]!, r);
	}
	const old = [...runs].filter(([run, r]) => r.names.includes(run + MARK) && now - r.at > QUIET_MS).map(([, r]) => r).sort((a, b) => b.at - a.at);
	for (const r of old.slice(keep)) for (const n of r.names) remove(join(root, n));
}

const mine = new Set<string>();
/**
 * Before a test makes the profile `path`: make space, and remove it at the
 * end of this process if that is a good one. A name without the number of the
 * process is used again by the next run, and stays.
 */
export function own(path: string): void {
	if (OURS.exec(basename(path))?.[1] !== basename(path)) return;
	writeFileSync(path + MARK, "");
	if (!mine.size) {
		prune(dirname(path));
		process.once("exit", (code) => { if (!code) for (const p of mine) drop(p); });
	}
	mine.add(path);
}

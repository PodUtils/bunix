// SPDX-License-Identifier: 0BSD
// Run each guest storage case in its own browser profile and native folders.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { Chrome, profile, PROMPT, Tab, TestSite } from "../site.ts";
import { launchFolderBrowser, allow } from "./user-dir.ts";

export interface Ctx {
	s: TestSite;
	b: Chrome;
	t: Tab;
	dir: string;
	/** A folder of the "PC". The page may read and write it. */
	pc: string;
	disk: string;
	/** Start the browser again with the same profile. `anew`: why Linux may start from its disk then (Tab.mayStartAnew). */
	again(init?: string, anew?: string): Promise<void>;
	say(line: string): void;
}

/** Call something of the page (globalThis.bunix). */
export const page = <T>(t: Tab, js: string): Promise<T> => t.p.evaluate(js);
export async function runCases(cases: Record<string, (c: Ctx) => Promise<void>>): Promise<void> {
	const names = process.argv.slice(2);
	let failed = 0;
	for (const [name, run] of Object.entries(cases)) {
		if (names.length && !names.includes(name)) continue;
		const s = await new TestSite().start(), dir = profile(`storage-${name}`), t0 = Date.now();
		mkdirSync(dirname(dir), { recursive: true });
		const native = mkdtempSync(join(dirname(dir), `folders-${name}-`)), pc = join(native, "PC"), disk = join(native, "Disk");
		for (const d of [pc, disk]) mkdirSync(join(d, "Work"), { recursive: true });
		mkdirSync(join(disk, "Second"));
		allow(dir, s.url.replace(/\/$/, ""), [join(pc, "Work"), join(disk, "Work"), join(disk, "Second"), ...(process.env.SMALL_DRIVE ? [process.env.SMALL_DRIVE] : [])].map((path) => ({ path, directory: true })));
		const c = { s, dir, pc: join(pc, "Work"), disk: join(disk, "Work"), say: (l: string) => console.log(`  ${name}, ${((Date.now() - t0) / 1000).toFixed(0)} s: ${l}`) } as Ctx;
		const open = async (first: boolean, init?: string, anew = "") => {
			c.b = await launchFolderBrowser(dir);
			if (init) await c.b.ctx.addInitScript(init);
			c.t = await Tab.open(c.b, s);
			if (first) {
				await c.t.make();
			}
			await c.t.waitRunning(undefined, anew);
			await c.t.waitText(PROMPT);
		};
		c.again = async (init, anew) => {
			await c.b.close().catch(() => {});
			await open(false, init, anew);
		};
		try {
			await open(true);
			await run(c);
			console.log(`ok: ${name} (${Math.round((Date.now() - t0) / 1000)} s)`);
		} catch (e) {
			failed++;
			console.log(`FAILED: ${name}: ${(e as Error).stack}`);
			console.log(await c.t?.report().then((r) => r.log.slice(-25).join("\n"), String), c.b?.console.slice(-10).join("\n"));
			await c.t?.p.screenshot({ path: `${dir}.png` }).catch(() => {});
		} finally {
			await c.b?.close();
			await s.stop();
			for (const d of [dir, native]) rmSync(d, { recursive: true, force: true });
		}
	}
	process.exitCode = failed ? 1 : 0;
}

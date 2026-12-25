// SPDX-License-Identifier: 0BSD
// A small runner for the end-to-end tests: each case has its own server and
// its own profile, and the runner says what failed with the logs of the page.

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { drop } from "../../mem/test/leftovers.ts";
import type { Options } from "../serve.ts";
import { Tools } from "./fsck.ts";
import { Chrome, profile, Tab, TestSite } from "./site.ts";

export class Bench {
	readonly name: string;
	readonly dir: string;
	readonly tools = new Tools();
	readonly s: TestSite;
	b!: Chrome;
	notes: string[] = [];

	constructor(name: string, o: Options = {}) {
		this.name = name;
		this.dir = profile(name);
		this.s = new TestSite({ ...o, first: (req, res, path) => this.tools.first(req, res, path) || (o.first?.(req, res, path) ?? false) });
	}

	/**
	 * Start (or start again) the browser with the profile of this case. After a
	 * kill Edge opens the old tabs by itself, and then the machine is in one of
	 * them. A case that wants that says it, and takes visit() of site.ts.
	 */
	async browser({ restores = false, ...o }: Parameters<typeof Chrome.launch>[1] & { restores?: boolean } = {}): Promise<Chrome> {
		if (!restores) rmSync(join(this.dir, "Default/Sessions"), { recursive: true, force: true });
		return this.b = await Chrome.launch(this.dir, o);
	}

	tab(init = ""): Promise<Tab> {
		return Tab.open(this.b, this.s, init);
	}

	/** Open the page and start the golden machine, with no setup. */
	async first(init = ""): Promise<Tab> {
		const t = await this.tab(init);
		await t.make();
		return t;
	}

	note(text: string): void {
		this.notes.push(text);
	}

	eq(got: unknown, want: unknown, what: string): void {
		assert.deepEqual(got, want, `${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
	}

	ok(v: unknown, what: string): void {
		assert.ok(v, what);
	}

	match(v: string | null, re: RegExp, what = ""): void {
		assert.match(v ?? "", re, what || undefined);
	}
}

/** What a case throws when it met its known fault and nothing else. */
export class KnownFault extends Error {}

/** `known`: a fault that is not repaired yet, in words. The case must meet it: when it does not, the case is red, and the mark has to go. */
export type Case = { options?: Options; known?: string; run: (x: Bench) => Promise<void> };

/** Run the cases that the command line names, or all. */
export async function main(cases: Record<string, Case>): Promise<void> {
	const want = process.argv.slice(2).filter((a) => !a.startsWith("-")), names = want.length ? want : Object.keys(cases);
	const bad: string[] = [];
	let failed = 0;
	for (const n of names) {
		const c = cases[n];
		if (!c) {
			console.log(`no case ${n}. Cases: ${Object.keys(cases).join(" ")}`);
			process.exit(64);
		}
		const x = new Bench(`e2e-${n}`, c.options), t0 = Date.now();
		await x.s.start();
		try {
			await x.browser();
			const met = await c.run(x).then(() => null, (e) => { if (c.known && e instanceof KnownFault) return e; throw e; });
			if (c.known && !met) throw new Error(`the known fault did not show, so this case needs its mark no more: ${c.known}`);
			if (met) console.log(`KNOWN ${n}: ${c.known}: ${met.message}`);
			console.log(`PASS ${n} (${((Date.now() - t0) / 1000).toFixed(0)} s)${x.notes.map((l) => `\n     ${l}`).join("")}`);
			await x.b.close();
			drop(x.dir);
		} catch (e) {
			failed++;
			console.log(`FAIL ${n} (${((Date.now() - t0) / 1000).toFixed(0)} s): ${(e as Error).stack}${x.notes.map((l) => `\n     ${l}`).join("")}`);
			for (const p of x.b?.ctx.pages() ?? []) {
				const t = new Tab(p, x.s), r = await Promise.race([t.report().catch(String), new Promise((f) => setTimeout(f, 3000, "no answer"))]);
				console.log(JSON.stringify(r, null, 1), (await Promise.race([t.text().catch(String), new Promise<string>((f) => setTimeout(f, 3000, ""))])).slice(-1200));
			}
			console.log(x.b?.console.slice(-20).join("\n"));
			await x.b?.close().catch(() => {});
			// The newest three stay for a look.
			bad.push(x.dir);
			if (bad.length > 3) drop(bad.shift()!);
		} finally {
			await x.s.stop();
		}
	}
	process.exit(failed ? 1 : 0);
}

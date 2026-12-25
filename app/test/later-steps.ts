// SPDX-License-Identifier: 0BSD
// What the cases about programs that come later have in common (later-add.ts, desktop-later.ts).

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readSite } from "./builds.ts";
import type { Bench } from "./case.ts";
import { leave, open, until } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

/** The user opens "Add or remove programs". */
export async function programs(t: Tab): Promise<void> {
	await t.p.click("#m-more");
	await t.p.click("[data-do=programs]");
	await until(t, "the list of the programs", "document.body.dataset.view === 'setup' && document.getElementById('setup').dataset.page === 'features'", 30_000);
}

/** The files of a site as links, with the relay of the one under test, and the content of all, as a host keeps it. */
export function deployed(out: string, files: string, ...content: string[]): string {
	const now = process.env.OUT!;
	rmSync(out, { recursive: true, force: true });
	mkdirSync(join(out, "c"), { recursive: true });
	for (const f of readdirSync(files)) if (f !== "c") cpSync(join(files, f), join(out, f), { recursive: true });
	for (const f of ["config.json", "relay.json"]) if (existsSync(join(now, f))) copyFileSync(join(now, f), join(out, f));
	for (const from of content) for (const d of readdirSync(join(from, "c"))) if (!existsSync(join(out, "c", d))) symlinkSync(join(from, "c", d), join(out, "c", d), "junction");
	return out;
}

/** A visit with the page of `site`. The first one after a deployment can still show the old page, and gets the new one behind it. */
export async function newPage(x: Bench, site: string): Promise<Tab> {
	for (let i = 0; i < 4; i++) {
		await x.browser();
		const t = await open(x);
		await t.waitRunning();
		if (await t.p.evaluate("bunix.site.build") === readSite(site).site.build) return t;
		for (const end = Date.now() + 60_000; Date.now() < end && !await t.p.evaluate("navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)"); await sleep(100));
		await leave(x, t);
	}
	throw new Error("the new page did not come");
}

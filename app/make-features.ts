// SPDX-License-Identifier: 0BSD
// Try each feature of each system, as a user gets it: the wizard installs it
// in a real browser, Linux starts again, and its check must pass. Setup
// offers only what is in the result, WORK/features/ID.json (pack.ts). The site
// must be built with FEATURES=all before, and once more after.
//
//   node make-features.ts [SYSTEM[:FEATURE[+FEATURE...]]...]
//
// Without a name: each feature alone, and then all of them together, because
// two features can stand in each other's way.
// It needs CHROME, NODE_PATH_DIR, OUT and WORK as build.sh does, and a way to
// the internet for the guest (config.json of the site).

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { found, type Found } from "./features-found.ts";
import { Chrome, need, sleep } from "./test/chrome.ts";
import { kitHooks } from "./test/kit.ts";
import { Tab, TestSite } from "./test/site.ts";
import type { Feature, System } from "./src/release.ts";
import { packages, sourceHash, type FeatureResults, type Package } from "./systems.ts";

const work = need("WORK"), LONGEST_MS = 40 * 60_000;
process.env.TEST_WORK ??= work;

/** The hash of a feature of a release, as if it stood in features.json (sourceHash). */
const sourceOf = ({ layer: _l, packs: _p, bytes: _b, space: _s, seconds: _t, ...f }: Feature): string => sourceHash(f);

/** Set a machine up with these features. The result is what each one cost. */
async function set(s: TestSite, p: Package, features: string[]): Promise<Record<string, Found>> {
	const profile = join(work, `features-profile-${process.pid}`);
	rmSync(profile, { recursive: true, force: true });
	await s.start();
	const b = await Chrome.launch(profile);
	try {
		const t = await Tab.open(b, s, kitHooks(s.release));
		await t.waitView("setup");
		// The trial says something about the site that ran, so that must be the site of the files that are here now.
		const site = await t.p.evaluate(`bunix.newest.systems[${JSON.stringify(p.id)}]`) as System;
		if (site.image !== p.root.sha256) throw new Error(`${p.id}: the site has another image. Build it again.`);
		for (const id of features) if (!site.features?.[id] || sourceOf(site.features[id]!) !== sourceHash(p.features[id]!)) throw new Error(`${p.id}: the site has another "${id}". Build it again.`);
		await t.p.evaluate(`void bunix.setup.install(bunix.newest, { format: 1, system: ${JSON.stringify(p.id)}, features: ${JSON.stringify(features)}, settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } })`);
		const out: Record<string, Found> = {};
		let at = Date.now(), now = "", from = 0;
		for (const end = Date.now() + LONGEST_MS; ;) {
			const x = await t.p.evaluate(`({ page: document.getElementById("setup").dataset.page, step: document.body.dataset.sceneStep, trouble: document.querySelector(".trouble:not([hidden]) button") && document.querySelector(".trouble").innerText,
				view: document.body.dataset.view, done: Object.keys(bunix.record?.setup?.done ?? {}), tested: [...bunix.setup.tested], lines: document.querySelector("#setup-say pre")?.textContent.split("\\n") ?? [], log: bunix.log })`) as { page: string; step: string; tested: string[]; trouble: string | null; view: string; done: string[]; lines: string[]; log: string[] };
			if (x.trouble || x.view === "problem" || Date.now() > end) throw new Error(`${p.id} with ${features.join(", ") || "nothing"}: ${x.trouble ?? x.view}\n${x.lines.slice(-30).join("\n")}\n${x.log.slice(-12).join("\n")}`);
			if (x.step === "features" && now !== "features") [at, from] = [Date.now(), x.lines.length];
			now = x.step ?? now;
			// The features are installed one after the other.
			for (const id of x.done) if (!out[id]) {
				out[id] = found(x.lines.slice(from), Date.now() - at);
				[at, from] = [Date.now(), x.lines.length];
			}
			// A feature that fails, or fails its test, is a question on the page, and that has ended the trial above.
			if (x.page === "ready") {
				const no = features.filter((id) => !x.tested.includes(id) || !out[id]);
				if (no.length) throw new Error(`${p.id}: no test or no numbers of ${no.join(", ")}`);
				return out;
			}
			await sleep(200);
		}
	} finally {
		await b.close();
		await s.stop();
		rmSync(profile, { recursive: true, force: true });
	}
}

const wanted = process.argv.slice(2), s = new TestSite();
mkdirSync(join(work, "features"), { recursive: true });
for (const p of packages()) {
	const all = Object.keys(p.features), mine = wanted.filter((w) => w.split(":")[0] === p.id);
	if (wanted.length && !mine.length || !all.length) continue;
	const file = join(work, "features", `${p.id}.json`), result: FeatureResults = { image: p.root.sha256, features: {} };
	// All features are tried again: until the last trial has ended, none counts, also after a cut.
	if (!mine.some((w) => w.includes(":"))) rmSync(file, { force: true });
	else if (existsSync(file)) {
		const old = JSON.parse(readFileSync(file, "utf8")) as FeatureResults;
		if (old.image === result.image) result.features = old.features;
	}
	const picked = mine.flatMap((w) => (w.includes(":") ? [w.split(":")[1]!.split("+")] : [])), sets = picked.length ? picked : [...all.map((id) => [id]), ...(all.length > 1 ? [all] : [])];
	for (const ids of sets) {
		const t0 = Date.now();
		try {
			const got = await set(s, p, ids);
			// The numbers of a feature are those of its own run.
			if (ids.length === 1) result.features[ids[0]!] = { of: sourceHash(p.features[ids[0]!]!), ...got[ids[0]!]! };
			console.log(`features: ${p.id} with ${ids.join(" + ")}: good, ${((Date.now() - t0) / 1000).toFixed(0)} s, ${JSON.stringify(got)}`);
		} catch (e) {
			process.exitCode = 1;
			for (const id of ids) delete result.features[id];
			console.error(`features: ${p.id} with ${ids.join(" + ")}: NOT GOOD, it is not offered: ${(e as Error).message}`);
		}
	}
	writeFileSync(`${file}.new`, `${JSON.stringify(result, null, "\t")}\n`);
	renameSync(`${file}.new`, file);
}

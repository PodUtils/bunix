// SPDX-License-Identifier: 0BSD
// Try each feature of each system, as a user gets it: the wizard installs it
// in a real browser, Linux starts again, and its check must pass. Then it is
// taken away, and the check must fail. Setup offers only what is in the
// result, tried.json beside the features.json of the system (pack.ts). It
// belongs into the repository, so that each build of the site has it; it
// counts only for this very image and these very features.
// The site must be built with FEATURES=all before, and once more after.
//
//   node make-features.ts [SYSTEM[:FEATURE[+FEATURE...]]...]
//
// Without a name: each feature alone, and then all of them together, because
// two features can stand in each other's way.
// It needs CHROME, NODE_PATH_DIR, OUT and WORK as build.sh does, and a way to
// the internet for the guest (config.json of the site).

import { renameSync, rmSync, writeFileSync } from "node:fs";
import { drop } from "../mem/test/leftovers.ts";
import { found, type Found } from "./features-found.ts";
import { Chrome, need, sleep } from "./test/chrome.ts";
import { profile, Tab, TestSite } from "./test/site.ts";
import { requiredLayers, sameList, selectionFor } from "./systems/layers.ts";
import { bundled, closure, rivals } from "./src/setup/choices.ts";
import type { Feature, Selection, System } from "./src/release.ts";
import { packages, selectionHash, sourceHash, type FeatureResults, type Package } from "./systems.ts";

const work = need("WORK"), LONGEST_MS = 40 * 60_000;
process.env.TEST_WORK ??= work;

/** The hash of a feature of a release, as if it stood in features.json (sourceHash). */
const sourceOf = ({ onBase: _onBase, layer: _l, packs: _p, bytes: _b, space: _s, seconds: _t, ...f }: Feature & { onBase?: true }): string => sourceHash(f);

/** What was switched on can be taken away again: then its test must fail, and Linux is well without it. */
async function off(t: Tab, p: Package, features: string[]): Promise<void> {
	if (!features.length) return;
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.p.evaluate(`bunix.programs.run(${JSON.stringify({ add: [], remove: [...features].reverse() })})`);
	const left = (await t.p.evaluate("bunix.record.features") as string[]).filter((id) => features.includes(id));
	if (left.length) throw new Error(`${p.id}: ${left.join(", ")} did not go away`);
	for (const id of features) {
		const [file, ...args] = p.features[id]!.check ?? [];
		if (file && (await t.p.evaluate(([file, args]) => (globalThis as never as { bunix: { session: { machine: { exec(o: object): Promise<{ exitCode: number }> } } } }).bunix.session.machine.exec({ file: "/usr/bin/env", args: [file, ...args as string[]], user: "user", timeout: 120_000 }), [file, args] as [string, string[]])).exitCode === 0) throw new Error(`${p.id}: ${id} still works after it was taken away`);
	}
}

/** Set a machine up with these features. The result is what each one cost. */
async function set(s: TestSite, p: Package, features: string[], selection: Selection | null): Promise<Record<string, Found>> {
	const dir = profile("feature-trial");
	await s.start();
	let b: Chrome | undefined;
	try {
		b = await Chrome.launch(dir);
		const t = await Tab.open(b, s);
		await t.waitView("setup");
		// The trial says something about the site that ran, so that must be the site of the files that are here now.
		const site = await t.p.evaluate(`bunix.newest.systems[${JSON.stringify(p.id)}]`) as System;
		if (site.image !== p.root.sha256) throw new Error(`${p.id}: the site has another image. Build it again.`);
		for (const id of features) {
			const { parts: _, ...definition } = p.features[id]!;
			if (!site.features?.[id] || sourceOf(site.features[id]!) !== sourceHash(definition)) throw new Error(`${p.id}: build the site again for ${id}`);
		}
		// A package trial measures installation even if a layer also contains the package.
		const choices = selection ? [selection] : [];
		if (selection && !site.selections?.some((x) => sameList(x.features, selection.features) && sameList(x.layers, selection.layers))) throw new Error("the selection changed before the trial");
		await t.p.evaluate(`globalThis.trialRelease = structuredClone(bunix.newest); trialRelease.systems[${JSON.stringify(p.id)}].selections = ${JSON.stringify(choices)}`);
		await t.p.evaluate("globalThis.said = []; bunix.setup.onLine = (l) => void said.push(l)");
		await t.p.evaluate(`void bunix.setup.install(trialRelease, { format: 1, system: ${JSON.stringify(p.id)}, features: ${JSON.stringify(features)}, settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } })`);
		const out: Record<string, Found> = {};
		let at = Date.now(), now = "", from = 0;
		for (const end = Date.now() + LONGEST_MS; ;) {
			const x = await t.p.evaluate(`({ page: document.getElementById("setup").dataset.page, step: document.body.dataset.sceneStep, trouble: document.querySelector(".trouble:not([hidden]) button") && document.querySelector(".trouble").innerText,
				view: document.body.dataset.view, done: Object.keys(bunix.record?.setup?.done ?? {}), tested: [...bunix.setup.tested], lines: said, log: bunix.log })`) as { page: string; step: string; tested: string[]; trouble: string | null; view: string; done: string[]; lines: string[]; log: string[] };
			if (x.trouble || x.view === "problem" || Date.now() > end) throw new Error(`${p.id} with ${features.join(", ") || "nothing"}: ${x.trouble ?? x.view}\n${x.lines.slice(-30).join("\n")}\n${x.log.slice(-12).join("\n")}`);
			if (x.step === "features" && now !== "features") [at, from] = [Date.now(), x.lines.length];
			now = x.step ?? now;
			// The features are installed one after the other.
			for (const id of x.done) if (!out[id]) {
				out[id] = found(x.lines.slice(from), Date.now() - at, p.features[id]!.packages.length > 0 && !selection?.features.includes(id));
				[at, from] = [Date.now(), x.lines.length];
			}
			// A feature that fails, or fails its test, is a question on the page, and that has ended the trial above.
			if (x.page === "ready") {
				const disks = await t.p.evaluate(`bunix.release.systems[${JSON.stringify(p.id)}].layers ?? []`) as string[];
				if (!sameList(disks, selection?.layers ?? [])) throw new Error("setup completed on different layers");
				const no = features.filter((id) => !x.tested.includes(id) || !selection?.features.includes(id) && !out[id]);
				if (no.length) throw new Error(`${p.id}: no test or no numbers of ${no.join(", ")}`);
				await off(t, p, features.filter((id) => !selection?.features.includes(id)));
				return out;
			}
			await sleep(200);
		}
	} finally {
		await b?.close();
		await s.stop();
		drop(dir);
	}
}

/** As many as can stand beside each other. */
const together = (all: Parameters<typeof bundled>[0], ids: string[]): string[] => bundled(all, ids.reduce<string[]>((l, id) => (closure(all, [id]).some((x) => rivals(x).some((r) => l.includes(r))) ? l : [...l, id]), []));

const wanted = process.argv.slice(2), s = new TestSite();
for (const p of packages()) {
	const system: System = s.release.systems[p.id]!, all = Object.keys(system.features ?? {}), mine = wanted.filter((w) => w.split(":")[0] === p.id);
	if (wanted.length && !mine.length || !all.length) continue;
	const file = p.triedFile, result: FeatureResults = { image: p.root.sha256, features: {} };
	// All features are tried again: until the last trial has ended, none counts, also after a cut.
	if (!mine.some((w) => w.includes(":"))) rmSync(file, { force: true });
	else if (p.tried?.image === result.image) Object.assign(result, p.tried);
	const picked = mine.flatMap((w) => w.includes(":") ? [w.split(":")[1]!.split("+")] : []);
	const key = (ids: string[]) => [...ids].sort().join("+");
	const chosen = (ids: string[]) => !picked.length || picked.some((x) => key(x) === key(ids));
	const selections = system.selections ?? [];
	const jobs: { ids: string[]; selection: Selection | null; all?: boolean }[] = selections.filter((s) => chosen(s.features)).map((selection) => ({ ids: selection.features, selection }));
	/** Large, or only in a layer: what needs it is tried on the layer. */
	const base = (id: string) => selections.some((s) => s.features.includes(id)) && (!system.features![id]!.packages.length || !!system.features![id]!.own);
	const packageIds = all.filter((id) => !closure(system.features!, [id]).some(base));
	const sets = picked.length ? picked : [...packageIds.map((id) => [id]), ...(packageIds.length > 1 ? [together(system.features!, packageIds)] : []),
		// A program on a layer of another feature, for example one for the desktop. When it has a layer too, somebody can still add it later.
		...all.filter((id) => !packageIds.includes(id) && (system.features![id]!.packages.length || !selections.some((s) => s.features.includes(id)))).map((id) => [id])];
	for (const asked of sets) {
		const [one] = asked, later = asked.length === 1 && !packageIds.includes(one!) && system.features![one!]!.packages.length > 0;
		if (later) {
			// All that it needs is there, from layers. Only its packages come.
			const ids = closure(system.features!, asked), selection = selectionFor(system, ids.filter((id) => id !== one));
			if (requiredLayers(system, ids).some((id) => !selection?.features.includes(id))) throw new Error(`no layers for what ${one} needs`);
			jobs.push({ ids, selection });
			continue;
		}
		// What a program needs comes with it, also from another layer.
		const ids = asked.every((id) => packageIds.includes(id)) ? asked : closure(system.features!, asked);
		if (ids.every((id) => packageIds.includes(id))) jobs.push({ ids, selection: null, all: !picked.length && ids.length > 1 });
		else if (!jobs.some((j) => key(j.ids) === key(ids))) {
			const selection = selections.find((s) => key(s.features) === key(ids)) ?? selectionFor(system, ids), no = requiredLayers(system, ids).filter((id) => !selection?.features.includes(id));
			if (selection && !no.length) jobs.push({ ids, selection });
			// Nobody can have all of them at the same time, so there is nothing to try. Who asks for such a set by name must hear it.
			else if (!picked.length) console.log(`features: ${p.id}: no release has ${ids.join(" + ")} together`);
			else throw new Error(`no complete installation for ${asked.join("+")}`);
		}
	}
	for (const { ids: planned, selection, all: together } of jobs) {
		// One that is not good by itself says nothing about the others.
		const ids = together ? planned.filter((id) => result.features[id]) : planned;
		if (!ids.length) continue;
		const t0 = Date.now(), exact = selection && key(ids) === key(selection.features);
		try {
			const got = await set(s, p, closure(system.features!, ids), selection);
			if (exact) (result.selections ??= {})[key(ids)] = selectionHash(p, selection);
			const own = ids.filter((id) => !selection?.features.includes(id));
			if (own.length === 1) result.features[own[0]!] = { of: sourceHash(p.features[own[0]!]!), ...got[own[0]!]! };
			console.log(`features: ${p.id} with ${ids.join(" + ")}: good, ${((Date.now() - t0) / 1000).toFixed(0)} s, ${JSON.stringify(got)}`);
		} catch (e) {
			process.exitCode = 1;
			if (selection && result.selections) delete result.selections[key(selection.features)];
			for (const id of ids) if (!selection?.features.includes(id)) delete result.features[id];
			console.error(`features: ${p.id} with ${ids.join(" + ")}: ${(e as Error).message}`);
		}
	}
	writeFileSync(`${file}.new`, `${JSON.stringify(result, null, "\t")}\n`);
	renameSync(`${file}.new`, file);
}

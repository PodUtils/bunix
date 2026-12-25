// SPDX-License-Identifier: 0BSD
// Run the normal template and copy checks on each published disk selection.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type { Release } from "../src/release.ts";
import { canBeGolden, packages, publishedSelections } from "../systems.ts";
import { snapshotLayers } from "./snapshot-layers.ts";

const app = resolve(import.meta.dirname, ".."), work = resolve(process.env.WORK!), out = resolve(process.env.OUT!);
if (process.argv[2] === "--page") {
	const available = packages().some(p => canBeGolden(p) && publishedSelections(p).some(({ selection }) =>
		existsSync(join(work, "golden", p.id, selection.features.join("+"), "golden.bin"))));
	if (available) console.log("yes");
	process.exit(0);
}
const { release: digest } = JSON.parse(readFileSync(join(out, "site.json"), "utf8"));
const release: Release = JSON.parse(readFileSync(join(out, "c", digest, "release.json"), "utf8"));
const dirs = (process.env.SYSTEMS ?? join(app, "systems/debian")).split(delimiter).filter(Boolean);
const run = (file: string, env = process.env) => execFileSync(process.execPath, [join(app, file)], { env, stdio: "inherit" });

// Keep the original build for a release without selections.
run("make-golden.ts");
for (const [i, pkg] of packages().entries()) {
	if (!canBeGolden(pkg)) continue;
	for (const selection of release.systems[pkg.id]!.selections ?? []) {
		const key = selection.features.join("+");
		const scratch = mkdtempSync(join(work, "golden-selection-"));
		console.log(`make-golden: ${pkg.id} with ${key}`);
		try {
			for (const dir of ["page", "sdk", "tools"]) symlinkSync(join(work, dir), join(scratch, dir), "junction");
			const env = { ...process.env, SYSTEMS: resolve(dirs[i]!), WORK: scratch, OUT: join(scratch, "site"), GOLDEN_SELECTION: key };
			mkdirSync(env.OUT);
			run("pack.ts", env);
			run("make-golden.ts", env);
			const approved = join(scratch, "golden", pkg.id), meta = join(approved, "golden.json");
			const layers = await snapshotLayers(join(approved, "golden.bin"), selection.layers, release.systems[pkg.id]!.diskGiB);
			writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), layers }));
			renameSync(approved, join(work, "golden", pkg.id, key));
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	}
}

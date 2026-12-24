// SPDX-License-Identifier: 0BSD
// The pages of setup without a machine, for pictures and for the test of the
// wizard. The release here is made up, and so are its numbers.

import type { Digest, Feature, Part, Release, System } from "../src/release.ts";
import { guessKeyboard, fullTag, zones } from "../src/setup/locale.ts";
import { Progress } from "../src/setup/progress.ts";
import { parseRecipe, type Recipe } from "../src/setup/recipe.ts";
import type { State } from "../src/setup/state.ts";
import { Wizard, type Pc } from "../src/setup/wizard.ts";

const parts: Record<Digest, Part> = {};
let count = 0;
const put = (role: Part["role"], mb: number): Digest => {
	const d = String(++count).padStart(64, "0");
	parts[d] = { role, need: "offline", bytes: mb * 1e6, files: ["x"] };
	return d;
};
const feature = (group: Feature["group"], mb: number, needs: string[] = [], recommended = false): Feature => ({ group, needs, recommended, packages: ["x"], layer: null, packs: [], bytes: mb * 1e6, space: mb * 3.2e6, seconds: mb * 0.9 });
const kernel = put("kernel", 5), runtime = put("runtime", 0.5);
const system = (title: string, version: string, mb: number, features: Record<string, Feature>): System => ({
	title, version, family: "linux", guest: { cpu: "aarch64", page: 4096 }, kernel, variant: { width: 32, smp: false }, image: put("image", mb), golden: null, packs: [], runtime, protocol: 1, restoreAbi: "", packAbi: "none",
	desktop: { part: put("desktop", 0.3), module: "x", worker: "worker.js", memoryMiB: 1024 }, disks: ["base", "changes"], abilities: ["save"], features, agent: { path: "/x", version: 2, limits: {} }, cmdline: "", cpus: 1, memoryMiB: 384, diskGiB: 32, firstBytes: 1,
});
const all = {
	desktop: feature("daily", 48, [], true), browser: feature("daily", 62, ["desktop"], true), office: feature("daily", 148, ["desktop"]), media: feature("daily", 71, ["desktop"]),
	python: feature("code", 12), node: feature("code", 21), code: feature("code", 64), containers: feature("server", 38), ssh: feature("server", 2),
};
const { desktop, browser, python, node, code, ssh } = all;
export const release: Release = {
	format: 1, title: "demo", system: "debian", parts,
	systems: { debian: system("Debian 13", "13.8", 216, all), arch: system("Arch Linux ARM", "2026.12.23", 234, { desktop, browser, python, code }), alpine: system("Alpine 3.25", "3.25", 17, { python, node, ssh }) },
};

const tag = fullTag(navigator.language), pc: Pc = {
	browser: "Edge 159", os: "Windows", memoryGiB: 8, free: 57e9, here: new Map(), net: "", rate: 3.1e6, slow: 1, saver: false, languages: navigator.languages, warnings: [],
	settings: { name: "", title: "", language: tag, keyboard: guessKeyboard(tag, null), zone: zones().own, memoryMiB: null, diskGiB: null },
};
if (new URLSearchParams(location.search).has("name")) pc.settings.name = "Anna Berg";
const root = document.getElementById("setup")!;
document.body.dataset.view = "setup";
const seen: { recipe: Recipe | null; progress: Progress | null } = { recipe: null, progress: null };
const start = (r: Release, x: Partial<Pc> = {}) => {
	const w = new Wizard(root, r, { ...pc, ...x }, {
		openSaved() {}, own: null, remember() {},
		async install(recipe, quick) {
			seen.recipe = recipe;
			w.close();
			seen.progress = new Progress(root, r, { recipe, quick }, () => {});
			seen.progress.show();
		},
	});
	w.go("welcome");
	return w;
};
Object.assign(globalThis, { demo: { start, release, pc, seen, parseRecipe, state: (s: State) => seen.progress!.state(s), wizard: start(release) } });

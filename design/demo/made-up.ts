// SPDX-License-Identifier: 0BSD
// A release, a PC and a terminal that do not exist, for the page of the design.

import type { Digest, Feature, Part, Release, System } from "../../app/src/release.ts";
import { fullTag, guessKeyboard, zones } from "../../app/src/setup/locale.ts";
import type { Pc } from "../../app/src/setup/wizard.ts";
import type { ClothOf } from "../src/draft.ts";

const parts: Record<Digest, Part> = {};
let count = 0;
const put = (role: Part["role"], mb: number): Digest => {
	const d = String(++count).padStart(64, "0");
	parts[d] = { role, need: "offline", bytes: mb * 1e6, files: ["x"] };
	return d;
};
const feature = (group: Feature["group"], mb: number, needs: string[] = [], recommended = false): Feature => ({ group, needs, recommended, packages: ["x"], layer: null, packs: [], bytes: mb * 1e6, space: mb * 3.2e6, seconds: mb * .9 });
const kernel = put("kernel", 5), runtime = put("runtime", .5);
const system = (title: string, version: string, mb: number, features: Record<string, Feature>): System => ({
	title, version, family: "linux", guest: { cpu: "aarch64", page: 4096 }, kernel, variant: { width: 32, smp: false }, image: put("image", mb), golden: null, packs: [], runtime, protocol: 1, restoreAbi: "", packAbi: "none",
	desktop: { part: put("desktop", .3), module: "x", memoryMiB: 1024 }, disks: ["base", "changes"], abilities: ["save"], features, agent: { path: "/x", version: 2, limits: {} }, cmdline: "", cpus: 1, memoryMiB: 384, diskGiB: 32, firstBytes: 1,
});
const all = {
	desktop: feature("daily", 48, [], true), browser: feature("daily", 62, ["desktop"], true), office: feature("daily", 148, ["desktop"]), media: feature("daily", 71, ["desktop"]),
	python: feature("code", 12), node: feature("code", 21), code: feature("code", 64), containers: feature("server", 38), ssh: feature("server", 2),
};
const { desktop, browser, office, python, node, code, ssh } = all;
export const release: Release = {
	format: 1, title: "design", system: "debian", parts,
	systems: { debian: system("Debian 13", "13.8", 216, all), ubuntu: system("Ubuntu 26.04", "26.04", 245, { desktop, browser, office, python, node, code }), arch: system("Arch Linux ARM", "2026.12", 234, { desktop, browser, python, code }), alpine: system("Alpine 3.25", "3.25", 17, { python, node, ssh }) },
};
const tag = fullTag(navigator.language);
export const pc: Pc = {
	browser: "Edge 159", os: "Windows", memoryGiB: 4, free: 61e9, here: new Map(), rate: 3.1e6, slow: 1, saver: false, languages: navigator.languages, warnings: [],
	settings: { name: "", title: "", language: tag, keyboard: guessKeyboard(tag, null), zone: zones().own, memoryMiB: null, diskGiB: null },
};

export function showTerminal(at: HTMLElement, { name = "linux" }: ClothOf): void {
	const pre = document.createElement("pre"), host = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
	pre.style.cssText = "max-height:none;margin:.4rem 0;font-size:.95rem";
	pre.textContent = `Debian GNU/Linux 13\n\nuser@${host}:~$ ls\nDocuments  Downloads  Music  Pictures\nuser@${host}:~$ `;
	at.replaceChildren(pre);
}

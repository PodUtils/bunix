// SPDX-License-Identifier: 0BSD
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const relief = join(import.meta.dirname, "../shots/relief");

/** Both builds use the same pictures, poster and preload URLs. `wanted`: the sets that a user of this site can reach, "debian-desktop"; `first`: the one of the first paint. */
export function scenePage(html: string, wanted: string[], first: string) {
	const sets = readdirSync(relief, { withFileTypes: true }).filter(f => f.isDirectory() && wanted.includes(f.name)).map(f => f.name).sort();
	const files: { name: string; path: string }[] = [];
	const links: string[] = [];
	for (const set of sets) for (const theme of ["light", "dark"]) {
		const dir = join(relief, set, theme);
		for (const f of readdirSync(dir).filter(f => f.endsWith(".webp")).sort()) {
			const name = `scene/${set}/${theme}/${f}`;
			files.push({ name, path: join(dir, f) });
			const plate = /^(\w+)\.([12])\.webp$/.exec(f);
			if (plate) links.push(`<link rel="preload" as="image" type="image/webp" fetchpriority="low" href="%BASE%${name}" data-set="${set}" data-theme="${theme}" data-scale="${plate[2]}" data-id="${plate[1]}">`);
		}
	}
	const css = readFileSync(join(relief, "inline.css"), "utf8").split("\n").filter(line => {
		// The line about the licence stays in the file, and out of each page.
		if (line.startsWith("/*")) return false;
		const set = /data-(?:preview|set)="([^"]+)"/.exec(line)?.[1];
		if (set) return sets.includes(set);
		if (/^#sheet\{--rr-(light|dark):/.test(line)) return sets.includes("debian-desktop");
		return true;
	}).join("\n");
	const head = `<style id="scene-poster">${css}</style>\n<template id="scene-preloads">\n${links.join("\n")}\n</template>`;
	return { files, page: html.replace("<!-- scene -->", () => head).replace("%PREVIEW%", first) };
}

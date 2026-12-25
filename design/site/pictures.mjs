// SPDX-License-Identifier: 0BSD
// Build guide and install pictures from the same layers as the Linux page.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

const design = join(import.meta.dirname, ".."), relief = join(design, "shots/relief");
const parts = JSON.parse(await readFile(join(design, "scene/photos/parts.json"), "utf8"));
const rules = await readFile(join(relief, "inline.css"), "utf8");
const dest = process.argv[2] ?? join(import.meta.dirname, "pictures");
const photo = async path => "data:image/webp;base64," + (await readFile(path)).toString("base64");
for (const theme of ["light", "dark"]) {
	const prefix = `#sheet[data-preview="debian-terminal"]{--rr-${theme}:`;
	const poster = rules.split("\n").find(line => line.startsWith(prefix))?.match(/base64,([^"]+)"/);
	if (!poster) throw Error(`Missing ${theme} terminal poster`);
	await writeFile(join(dest, `terminal-rest-${theme}.webp`), Buffer.from(poster[1], "base64"));
}
function layersFor(set, ids) {
	return ids.map(id => {
		const part = parts[set].find(p => p.id === id);
		if (!part) throw Error(`Missing desktop layer ${id}`);
		if (id === "firefox") return { ...part, crop: null };
		const line = rules.split("\n").find(s => s.startsWith(`.rr-stack[data-set="${set}"] [data-id="${id}"]{`));
		const match = line?.match(/--rr-size:([\d.]+)% ([\d.]+)%;--rr-pos:([\d.]+)% ([\d.]+)%/);
		if (!match) throw Error(`Missing atlas position for ${id}`);
		return { ...part, crop: match.slice(1).map(Number) };
	});
}
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
try {
	const page = await browser.newPage();
	const jobs = ["light", "dark"].map(theme => ({
		set: "debian-desktop", theme, name: `firefox-${theme}`, ids: ["wall", "icons", "files", "firefox", "dock-browser", "clock"],
	}));
	for (const system of ["debian", "arch", "ubuntu"]) {
		const set = system + "-terminal";
		jobs.push({ set, theme: "light", name: set + "-light", ids: parts[set].map(p => p.id) });
	}
	for (const { set, theme, name, ids } of jobs) {
		const dir = join(relief, set, theme), layers = layersFor(set, ids);
		const src = [await photo(join(dir, "core.1.webp"))];
		if (ids.includes("firefox")) src.push(await photo(join(dir, "firefox.1.webp")));
		const url = await page.evaluate(async ({ layers, src }) => {
			const [atlas, firefox] = await Promise.all(src.map(async url => {
				const image = new Image();
				image.src = url;
				await image.decode();
				return image;
			}));
			const canvas = document.createElement("canvas");
			canvas.width = 800;
			canvas.height = 500;
			const ctx = canvas.getContext("2d");
			for (const { id, x, y, w, h, crop } of layers) {
				ctx.save();
				if (id === "files" || id === "firefox") {
					ctx.shadowColor = "rgba(30, 28, 24, .25)";
					ctx.shadowBlur = 9;
					ctx.shadowOffsetY = 3;
				}
				if (crop) {
					const [width, height, left, top] = crop;
					const sw = Math.round(atlas.width * 100 / width), sh = Math.round(atlas.height * 100 / height);
					const sx = Math.round((atlas.width - sw) * left / 100), sy = Math.round((atlas.height - sh) * top / 100);
					ctx.drawImage(atlas, sx, sy, sw, sh, Math.round(x), Math.round(y), Math.round(w), Math.round(h));
				} else ctx.drawImage(firefox, x, y, w, h);
				ctx.restore();
			}
			return canvas.toDataURL("image/webp", .97);
		}, { layers, src });
		await writeFile(join(dest, `${name}.webp`), Buffer.from(url.split(",")[1], "base64"));
	}
} finally { await browser.close(); }

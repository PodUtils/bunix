// SPDX-License-Identifier: 0BSD
// node design/scene/crop-terminal.mjs RECORDING PHOTOS [SYSTEM]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const [input, out, system = "debian"] = process.argv.slice(2);
if (!input || !out) throw new Error("Expected a recording directory and a photograph directory");
const b = await chromium.launch({ executablePath: process.env.CHROME });
try {
	const p = await b.newPage();
	const parts = [{ id: "wall", what: "the terminal background", x: 0, y: 0, w: 800, h: 500 }];
	mkdirSync(out, { recursive: true });
	for (const scale of [1, 2]) for (const theme of ["light", "dark"]) {
		const data = readFileSync(join(input, `${system}-${theme}-${scale}x.png`));
		const made = await p.evaluate(async ({ png, scale, parts }) => {
			const im = new Image();
			im.src = `data:image/png;base64,${png}`;
			await im.decode();
			const canvas = document.createElement("canvas");
			canvas.width = im.width;
			canvas.height = im.height;
			const ctx = canvas.getContext("2d", { willReadFrequently: true });
			ctx.drawImage(im, 0, 0);
			const rgb = ctx.getImageData(0, 0, im.width, im.height).data;
			const ground = [...rgb.slice(-4, -1)];
			if (parts.length === 1) {
				const rows = [];
				for (let y = 0; y < im.height; y++) {
					let ink = 0;
					for (let x = 0; x < im.width; x++) {
						const i = (y * im.width + x) * 4;
						if (ground.some((v, c) => Math.abs(rgb[i + c] - v) > 28)) ink++;
					}
					if (ink >= 2) rows.push(y);
				}
				const groups = [];
				for (const y of rows) {
					if (!groups.length || y > groups.at(-1)[1] + 2) groups.push([y, y]);
					else groups.at(-1)[1] = y;
				}
				for (let i = 0; i < 4; i++) {
					const top = i ? groups[Math.floor(groups.length * i / 4)][0] : 0;
					const end = i < 3 ? groups[Math.floor(groups.length * (i + 1) / 4)][0] : rows.at(-1) + 2;
					parts.push({ id: `text${i}`, what: "lines of the real shell", x: 8, y: 12 + top, w: im.width, h: end - top });
				}
			}
			const files = [];
			for (const part of parts) {
				canvas.width = part.w * scale;
				canvas.height = part.h * scale;
				ctx.fillStyle = `rgb(${ground.join(" ")})`;
				ctx.fillRect(0, 0, canvas.width, canvas.height);
				if (part.id !== "wall") ctx.drawImage(im, 0, -(part.y - 12) * scale);
				files.push([part.id, canvas.toDataURL("image/webp", 1).split(",")[1]]);
			}
			return { parts, files };
		}, { png: data.toString("base64"), parts, scale });
		if (parts.length === 1) parts.push(...made.parts.slice(1));
		for (const [name, encoded] of made.files) {
			const image = Buffer.from(encoded, "base64");
			assert.ok(image.includes(Buffer.from("VP8L")), "lossless WebP");
			writeFileSync(join(out, `${system}-terminal-${theme}-${scale}x-${name}.webp`), image);
		}
	}
	const inventory = join(out, "parts.json");
	const all = JSON.parse(readFileSync(inventory, "utf8"));
	all[`${system}-terminal`] = parts;
	writeFileSync(inventory, JSON.stringify(all, null, 1) + "\n", "utf8");
	console.log(parts);
} finally { await b.close(); }

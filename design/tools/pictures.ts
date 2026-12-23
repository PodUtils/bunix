// SPDX-License-Identifier: 0BSD
// Makes the pictures that need a graphics card, in a browser: the wallpapers
// of the desktop inside Linux. tools/README in design/README.md says how.

import { clothOf, DYES, over } from "../src/draft.ts";
import { pictures } from "../src/scene/scene.ts";

const GROUND = { light: "#eeefea", dark: "#24211e" };

/** The table with the cloth at the right. The left half is free for icons, and the lower edge is a little darker for the bar. */
async function wallpaper(system: string, theme: "light" | "dark", w: number, h: number): Promise<Blob> {
	const c = Object.assign(document.createElement("canvas"), { width: w, height: h }), g = c.getContext("2d")!, dark = theme === "dark";
	const place = { left: w * .47, top: h * .1, width: w * .56, height: h * .8 };
	const [cloth] = await pictures([{ cloth: clothOf({ system, features: ["desktop", "browser", "office"], name: "bunix" }), pose: "awake", part: 1 }], w, h, { dark }, 0, "image/png", place);
	g.fillStyle = GROUND[theme];
	g.fillRect(0, 0, w, h);
	const low = g.createLinearGradient(0, h * .86, 0, h);
	low.addColorStop(0, "rgb(20 26 28 / 0%)");
	low.addColorStop(1, dark ? "rgb(10 9 8 / 34%)" : "rgb(33 41 43 / 7%)");
	g.drawImage(await createImageBitmap(cloth!), 0, 0);
	g.fillStyle = low;
	g.fillRect(0, 0, w, h);
	return new Promise((r) => c.toBlob((b) => r(b!), "image/jpeg", .9));
}
Object.assign(globalThis, { wallpaper, put: async (name: string, b: Blob) => (await fetch(`/out/${name}`, { method: "PUT", body: b })).status });

/** The hem for the bar of the desktop: threads of `high` pixels, two rows, and one period of the pattern. */
async function hem(theme: "light" | "dark", high: number): Promise<Blob> {
	const c = document.createElement("canvas"), g = c.getContext("2d")!, cloth = clothOf({ features: ["desktop", "browser"], name: "bunix" }), dark = theme === "dark";
	// One row of the weave for each pixel of the height, and three pixels along for each crossing.
	const all = cloth.picks;
	Object.assign(c, { width: all * 3, height: high });
	for (let p = 0; p < all; p++) for (let y = 0; y < high; y++) {
		const e = Math.floor(cloth.ends / 2) + y, up = over(cloth.rows[p]!.weave, e, p);
		g.fillStyle = DYES[up ? cloth.warp[e]! : cloth.rows[p]!.dye][dark ? 1 : 0];
		g.fillRect(p * 3, y, 3, 1);
	}
	return new Promise((r) => c.toBlob((b) => r(b!), "image/png"));
}
Object.assign(globalThis, { hem });

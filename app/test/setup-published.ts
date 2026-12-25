// SPDX-License-Identifier: 0BSD
// Open the program list with an older image. No package server is needed.
import { createHash } from "node:crypto";
import type { App } from "../src/main.ts";
import type { Feature } from "../src/release.ts";
import { main } from "./case.ts";

await main({
	image: { async run(x) {
		const tab = await x.first();
		await tab.waitRunning();
		const archive = x.s.release, system = archive.systems[archive.system]!;
		const desktop: Feature = { group: "desktop", needs: [], packages: ["bunix-desktop"], layer: null, packs: [], bytes: 5000000, space: 6000000, seconds: 180 };
		system.features = { desktop };
		const bytes = JSON.stringify(archive), digest = createHash("sha256").update(bytes).digest("hex");
		const path = `/c/${digest}/release.json`;
		let listed = true;
		x.s.options.first = (_, res, name) => {
			if (name !== "/releases.json" && name !== path) return false;
			const index = { format: 1, builds: [], releases: listed ? [digest] : [], images: { [system.image]: digest } };
			res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
			res.end(name === path ? bytes : JSON.stringify(index));
			return true;
		};

		// The saved machine knows only the layer. The current site now uses a different base image.
		await tab.p.evaluate((feature) => {
			const app = (globalThis as unknown as { bunix: App }).bunix, session = app.session!;
			session.system.features = { desktop: { ...feature, packages: [] } };
			const id = session.record.system;
			app.newest = { ...session.release, systems: { [id]: { ...session.system, image: "1".repeat(64) } } };
		}, desktop);
		const open = async () => {
			await tab.p.click("#m-more");
			await tab.p.click("[data-do=programs]");
			await tab.waitView("setup");
		};
		await open();
		x.eq(await tab.p.evaluate("document.getElementById('feature-desktop')?.matches(':enabled:not(:checked)')"), true, "the desktop package is offered");
		x.ok(x.s.asked.includes(path), "the page read the release for the installed image");
		await tab.p.click("#feature-desktop");
		x.match(await tab.p.textContent("#setup"), /Adding the desktop took about 3 minutes on the test PC\./);
		await tab.p.click("#setup-back");
		await tab.waitView("machine");
		// The same offer reaches a Linux whose desktop belongs to its original layer.
		await tab.p.evaluate(() => {
			const session = (globalThis as unknown as { bunix: App }).bunix.session!;
			session.system.layered = ["desktop"];
		});
		await open();
		x.eq(await tab.p.evaluate("document.getElementById('feature-desktop')?.matches(':checked:disabled')"), true, "the desktop from the layer stays");
		x.eq(await tab.p.evaluate("bunix.record.features.includes('desktop')"), true, "the record keeps the desktop");
		await tab.p.click("#setup-back");
		await tab.p.evaluate(() => {
			const session = (globalThis as unknown as { bunix: App }).bunix.session!;
			session.system.layered = [];
		});
		listed = false;
		await open();
		x.eq(await tab.p.evaluate("!!document.getElementById('programs-never')"), true, "without a listed release the desktop needs a layer");
		x.eq(await tab.p.evaluate("!!document.querySelector('#feature-desktop:enabled')"), false, "no untested package is offered");
		await tab.p.click("#setup-back");
		const query = await tab.sh("LC_ALL=C dpkg-query -W bunix-desktop");
		x.eq(query.exitCode, 1, "opening the list and going back installed nothing");
		x.match(query.stderr, /no packages found matching bunix-desktop/i);
	} },
});

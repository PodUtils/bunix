// SPDX-License-Identifier: 0BSD
// OLD_SITE holds the public release. OUT holds the page under test.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { App } from "../src/main.ts";
import { readSite, Switch } from "./builds.ts";
import { main } from "./case.ts";
import { need } from "./chrome.ts";
import { programs } from "./later-steps.ts";
import { leave, open, own, press } from "./setup-steps.ts";
import { sleep } from "./site.ts";

await main({
	layer: { async run(x) {
		const old = need("OLD_SITE"), now = need("OUT"), build = readSite(old).site.build;
		const dir = mkdtempSync(x.dir + "-update-"), show = new Switch(x, old);
		try {
			// A deployment keeps the files of both releases at their content addresses.
			mkdirSync(join(dir, "c"));
			for (const file of readdirSync(now)) if (file !== "c") cpSync(join(now, file), join(dir, file), { recursive: true });
			for (const site of [now, old]) for (const digest of readdirSync(join(site, "c"))) {
				const dest = join(dir, "c", digest);
				if (!existsSync(dest)) symlinkSync(join(site, "c", digest), dest, "junction");
			}
			await show.to(old);
			let tab = await open(x);
			x.eq(await tab.p.evaluate("bunix.site.build"), build, "setup runs on the old site");
			await own(tab, "use");
			await tab.p.click("#use-desktop");
			await tab.p.click("#setup button.main");
			await tab.waitFor("document.getElementById('feature-browser')");
			if (await tab.p.evaluate("document.getElementById('feature-browser').checked")) await tab.p.click("#feature-browser");
			await press(x, tab, ["features", "pc", "summary"]);
			await tab.p.click("#setup button.main");
			await tab.waitRunning();
			await tab.must("echo mine >/home/user/kept; sync");
			await tab.parked();
			await leave(x, tab);
			await show.to(dir);
			for (let visit = 1; ; visit++) {
				await x.browser();
				tab = await open(x);
				await tab.waitRunning();
				if (await tab.p.evaluate("bunix.site.build") === readSite(now).site.build) break;
				x.ok(visit < 4, "the installed machine opens on the new page");
				for (const end = Date.now() + 60_000; !await tab.p.evaluate("navigator.serviceWorker.getRegistration().then(r => !!r?.waiting)");) {
					x.ok(Date.now() < end, "the new page is ready for the next visit");
					await sleep(200);
				}
				await tab.parked();
				await leave(x, tab);
			}
			x.eq(await tab.p.evaluate("bunix.session.system.layered.includes('desktop')"), true, "the public desktop layer is mounted");
			// Only the new package listing is a fixture. The layer and dpkg database come from the old setup.
			await tab.p.evaluate(() => {
				const app = (globalThis as unknown as { bunix: App }).bunix, session = app.session!;
				const system = session.system, features = system.features!;
				app.newest = { ...session.release, systems: { [session.record.system]: {
					...system, features: { ...features, desktop: { ...features.desktop!, packages: ["bunix-desktop"] } },
				} } };
			});
			await programs(tab);
			if (!await tab.p.evaluate("!!document.getElementById('feature-desktop')")) await tab.p.click("#features-all");
			x.eq(await tab.p.evaluate("document.getElementById('feature-desktop')?.matches(':checked:disabled')"), true, "the layer supplies the desktop");
			await tab.p.click("#setup-back");
			x.eq(await tab.p.evaluate("bunix.record.features.includes('desktop')"), true, "the desktop stays in the record");
			x.eq(await tab.must("test -x /usr/lib/podos/web-desktop && cat /home/user/kept"), "mine", "the desktop and the user's file");
			const query = await tab.sh("LC_ALL=C dpkg-query -W bunix-desktop");
			x.eq(query.exitCode, 1, "there is no desktop package");
			x.match(query.stderr, /no packages found matching bunix-desktop/i);
			x.note(`Public build ${build}. The new package listing did not change the installed desktop.`);
		} finally {
			show.end();
			rmSync(dir, { recursive: true, force: true });
		}
	} },
});

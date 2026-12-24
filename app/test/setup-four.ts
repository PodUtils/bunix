// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { costOf } from "../src/setup/catalog.ts";
import { entry } from "../src/setup/choices.ts";
import type { Feature, Release } from "../src/release.ts";
import { size } from "../src/words.ts";
import type { Bench } from "./case.ts";
import { page } from "./setup-steps.ts";

function four(source: Release, terminalOnly: boolean): Release {
	const base = source.systems[source.system]!;
	const parts = { ...source.parts };
	const programs: Record<string, Feature> = {};
	for (const [id, bytes] of [["desktop", 50e6], ["browser", 20e6], ["office", 60e6], ["media", 10e6]] as const) {
		const item = entry(id)!;
		programs[id] = { group: item.group, recommended: !!item.usual, needs: item.needs ?? [], packages: [], bytes, space: bytes, seconds: 3, packs: [], layer: null };
	}
	const systems: Release["systems"] = {};
	for (const [id, version, bytes] of [["debian", "13.8", 80e6], ["ubuntu", "26.04", 100e6], ["arch", "2026.12", 60e6], ["alpine", "3.25", 20e6]] as const) {
		const image = String(bytes).padStart(64, "0");
		parts[image] = { role: "image", need: "offline", bytes, files: ["image.erofs"] };
		systems[id] = { ...base, title: id, version, image, selections: [], features: terminalOnly && id === "alpine" ? {} : programs };
	}
	return { ...source, system: "debian", systems, parts };
}

export async function fourSystems(x: Bench): Promise<void> {
	for (const [gib, bare] of [[8, false], [4, false], [4, true]] as const) {
		const t = await x.tab("localStorage.removeItem('bunix.setup')");
		await t.waitView("setup");
		await t.p.setViewportSize({ width: 360, height: 740 });
		const release = four(x.s.release, bare);
		await t.p.evaluate(async ([r, memory]) => {
			Object.defineProperty(navigator, "deviceMemory", { value: memory, configurable: true });
			const { bunix } = globalThis as unknown as { bunix: { setup: { open(r: Release, warnings: never[], free: number): Promise<void> } } };
			await bunix.setup.open(r, [], 50e9);
		}, [release, gib] as const);
		const offer = await t.p.textContent("#setup-offer");
		x.match(offer, /Debian/);
		x.eq(/desktop/i.test(offer ?? ""), gib === 8, "the desktop recommendation for this PC");
		x.eq(/web browser/i.test(offer ?? ""), gib === 8, "the browser recommendation for this PC");
		await t.p.press("#setup-own", "Enter");
		const cdp = await x.b.ctx.newCDPSession(t.p);
		const ax = await cdp.send("Accessibility.getFullAXTree") as { nodes: { role?: { value: string }; name?: { value: string }; description?: { value: string } }[] };
		const radios = ax.nodes.filter((n) => n.role?.value === "radio");
		const titles = ["Debian", "Ubuntu", "Arch Linux", "Alpine Linux"];
		x.eq(radios.length, titles.length, "the screen reader can reach each system");
		for (const [i, id] of Object.keys(release.systems).entries()) {
			assert.ok(radios[i]?.name?.value.includes(titles[i]!));
			const description = radios[i]?.description?.value ?? "";
			assert.ok(description.includes(size(costOf(release, { system: id, features: [] }).parts)), description);
		}
		x.ok(await t.p.evaluate("document.documentElement.scrollWidth <= innerWidth"), "the system page fits at 360 px");
		if (bare) {
			await t.p.press("#system-debian", "ArrowLeft");
			x.eq(await t.p.evaluate("document.activeElement.id"), "system-alpine", "keyboard focus wraps to the last system");
			await t.p.press("#setup-next", "Enter");
			x.eq(await page(t), "pc", "a terminal-only system skips the desktop question");
		} else {
			await t.p.press("#system-debian", "ArrowRight");
			x.eq(await t.p.evaluate("document.activeElement.id"), "system-ubuntu", "keyboard focus follows the chosen system");
			await t.p.press("#setup-next", "Enter");
			x.eq(await page(t), "use", "a desktop is offered");
			x.eq(await t.p.evaluate("document.querySelector('#setup input[name=use]:checked').id"), gib === 8 ? "use-desktop" : "use-terminal", "the selected edition");
			if (gib === 8) await t.p.press("#use-desktop", "ArrowRight");
			await t.p.press("#use-terminal", "ArrowLeft");
			x.ok(await t.p.evaluate("document.getElementById('use-desktop').checked"), "one arrow selects the desktop");
			await t.p.press("#setup-next", "Enter");
			x.eq(await page(t), "features", "program choices after choosing the desktop");
			for (const id of ["browser", "office", "media"]) x.ok(await t.p.evaluate("!!document.getElementById('feature-" + id + "')"), id + " is offered");
		}
		await t.p.close();
	}
}

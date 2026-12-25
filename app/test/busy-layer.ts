// SPDX-License-Identifier: 0BSD
// A real setup with an optional layer. Wait through the full Retry-After interval.
import { main } from "./case.ts";
import { open, own, page } from "./setup-steps.ts";
import { sleep } from "./site.ts";

let targets = new Set<string>(), end = 0, refused = 0, resumed = false;
await main({ layer: {
	options: { first: (_req, res, path) => {
		if (!targets.has(path)) return false;
		const now = Date.now();
		if (!end) end = now + 900_000;
		if (now >= end) {
			resumed = true;
			return false;
		}
		refused++;
		res.writeHead(429, { "retry-after": String(Math.ceil((end - now) / 1000)), "cache-control": "no-store" }).end();
		return true;
	} },
	async run(x) {
		const t = await open(x), s = x.s.main;
		const selections = s.selections ?? [];
		x.ok(selections.length, "the test site has a layer");
		targets = new Set(selections.flatMap(selection => selection.layers.flatMap(d =>
			x.s.release.parts[d]!.files.map(f => "/c/" + d + "/" + f))));
		// A small test site can provide the tools layer alone. Release sites have the desktop.
		if (selections.every(sel => sel.features.join() === "tools")) {
			await own(t, "features", "terminal");
			if (!await t.p.evaluate("document.getElementById('feature-tools').checked")) await t.p.click("#feature-tools");
			while (await page(t) !== "progress") {
				const was = await page(t);
				await t.p.click("#setup button.main");
				await t.waitFor(`document.getElementById('setup').dataset.page !== ${JSON.stringify(was)}`, 20_000);
			}
		} else await t.p.click("#setup button.main");
		for (const limit = Date.now() + 120_000; !end && Date.now() < limit;) await sleep(250);
		x.ok(end, "setup asked for one of the selected layers");
		await t.waitFor("document.querySelector('.site-busy')?.checkVisibility()", 15_000);
		let question = "";
		while (Date.now() < end + 30_000 && !resumed) {
			question ||= await t.p.evaluate<string, void>("document.querySelector('.trouble:not([hidden]) button')?.parentElement?.parentElement?.innerText ?? ''");
			await sleep(1000);
		}
		const automatic = resumed;
		x.note(`Refusals ${refused}. Retried after recovery without a click: ${automatic}. Question: ${question}`);
		if (!automatic && question) {
			await t.p.click(".trouble button");
			for (const limit = Date.now() + 30_000; !resumed && Date.now() < limit;) await sleep(250);
			x.ok(resumed, "the same server and layer work after Try again");
			x.note("The same layer was requested after Try again.");
		}
		x.ok(automatic, "setup continues automatically after the announced pause");
	},
} });

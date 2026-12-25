// SPDX-License-Identifier: 0BSD
// Use the normal setup page. The second origin can answer but lacks this release.
import { main, type Case } from "./case.ts";
import { open } from "./setup-steps.ts";
import { sleep } from "./site.ts";

function setupPause(withMirror: boolean): Case {
	let armed = false, end = 0, recovered = false, refusals = 0, missing = 0;
	let origin = "";
	return {
		options: { first: (req, res, path) => {
			if (path === "/config.json") {
				const mirror = new URL("http://" + req.headers.host);
				mirror.hostname = "127.0.0.1";
				origin = mirror.origin;
				res.setHeader("content-type", "application/json");
				res.end(JSON.stringify({ spare: withMirror ? [origin + "/mirror/"] : [] }));
				return true;
			}
			if (path.startsWith("/mirror/")) {
				missing++;
				res.writeHead(404, { "access-control-allow-origin": "*", "cache-control": "no-store" }).end();
				return true;
			}
			if (!armed || !/\/\d+k-\d+$/.test(path)) return false;
			const now = Date.now();
			if (!end) end = now + 8000;
			if (now >= end) {
				recovered = true;
				return false;
			}
			refusals++;
			res.writeHead(429, { "retry-after": String(Math.ceil((end - now) / 1000)), "cache-control": "no-store" }).end();
			return true;
		} },
		async run(x) {
			const t = await open(x);
			await t.p.click("#setup button.main");
			await t.waitFor("!!document.querySelector('#setup .setup-total')");
			armed = true;
			for (const limit = Date.now() + 90_000; !end && Date.now() < limit;) await sleep(100);
			x.ok(end, "the primary returned 429");
			let visible = false;
			while (Date.now() < end) {
				visible ||= await t.p.evaluate<boolean, void>("document.querySelector('.site-busy')?.checkVisibility() ?? false");
				await sleep(100);
			}
			for (const limit = Date.now() + 30_000; !recovered && Date.now() < limit;) await sleep(100);
			x.note(`Primary refusals ${refusals}. Missing mirror responses ${missing}. Download resumed ${recovered}. Busy message visible ${visible}.`);
			x.ok(recovered, "the primary resumed sending pieces");
			x.eq(missing > 0, withMirror, "the secondary was asked when configured");
			x.ok(visible, "show the busy message while setup waits for the only usable origin");
		},
	};
}

await main({ "primary-only": setupPause(false), "missing-mirror": setupPause(true) });

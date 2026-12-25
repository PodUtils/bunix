// SPDX-License-Identifier: 0BSD
// Use the normal setup page. The second origin can answer but lacks this release.
import { main, type Case } from "./case.ts";
import { open } from "./setup-steps.ts";
import { sleep } from "./site.ts";

function setupPause(withMirror: boolean, reload = false): Case {
	let armed = false, end = 0, recovered = false, refusals = 0, missing = 0;
	return {
		options: { first: (req, res, path) => {
			if (path === "/config.json") {
				const mirror = new URL("http://" + req.headers.host);
				mirror.hostname = "127.0.0.1";
				res.setHeader("content-type", "application/json");
				res.end(JSON.stringify({ spare: withMirror ? [mirror.origin + "/mirror/"] : [] }));
				return true;
			}
			if (path.startsWith("/mirror/")) {
				missing++;
				res.writeHead(404, { "access-control-allow-origin": "*", "cache-control": "no-store" }).end();
				return true;
			}
			if (!armed || !/\/\d+k-\d+$/.test(path)) return false;
			const now = Date.now();
			if (!end) end = now + (reload ? 20_000 : 8000);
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
			const message = "document.querySelector('.site-busy')?.checkVisibility() ?? false";
			if (reload) {
				await t.waitFor(message, 6000);
				x.ok(await t.p.evaluate("caches.match(location.origin + '/.bunix-retry-after', { cacheName: 'bunix-retry-after' }).then(async r => r && Number(await r.text()) > Date.now())"), "the browser saved the future deadline");
				const before = refusals, id = await t.p.evaluate("bunix.record.id");
				await t.p.reload();
				await t.waitFor("!!document.querySelector('#setup .setup-total')");
				x.eq(await t.p.evaluate("bunix.record.id"), id, "the same setup after reload");
				x.ok(end - Date.now() > 5000, "at least two display updates before the deadline");
				x.note(`Before reload the message was visible. The site had returned ${before} refusals.`);
			}
			let visible = false;
			while (Date.now() < end) {
				visible ||= await t.p.evaluate<boolean, void>(message);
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

await main({ "primary-only": setupPause(false), "missing-mirror": setupPause(true), "reload-pause": setupPause(false, true) });

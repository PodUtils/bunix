// SPDX-License-Identifier: 0BSD
import type { Case } from "./case.ts";
import { open, ready, usual, works } from "./setup-steps.ts";
import { sleep } from "./site.ts";

/** Refuse the whole site from the first image piece until the deadline. */
export function busy(seconds: number): Case {
	let armed = false, end = 0;
	const refused: string[] = [];
	return {
		options: { first: (_req, res, path) => {
			if (path === "/config.json" && !end) {
				res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ spare: ["r/"] }));
				return true;
			}
			const now = Date.now();
			if (armed && !end && /\/\d+k-\d+$/.test(path)) end = now + seconds * 1000;
			if (now >= end) return false;
			refused.push(path);
			res.writeHead(429, { "retry-after": String(Math.ceil((end - now) / 1000)), "cache-control": "no-store" }).end("error code: 1015");
			return true;
		} },
		async run(x) {
			const t = await open(x);
			armed = true;
			await t.p.click("#setup button.main");
			for (const until = Date.now() + 60_000; !end && Date.now() < until;) await sleep(100);
			x.ok(end, "setup requested an image piece");
			let sawBusy = false;
			while (Date.now() < end) {
				sawBusy ||= await t.p.evaluate("/site is busy/i.test(document.querySelector('#setup').innerText) && /continue.*(automatically|on its own)/i.test(document.querySelector('#setup').innerText)");
				await sleep(250);
			}
			const spare = refused.filter((path) => path.startsWith("/r/")).length;
			x.note(`${seconds} s: ${refused.length} requests during the pause, ${spare} to the spare path, busy message: ${sawBusy}`);
			x.ok(refused.length <= 5, `at most five requests during the pause: ${refused.join(" ")}`);
			x.eq(spare, 0, "requests to the spare path");
			x.ok(sawBusy, "setup explains the automatic retry");
			await ready(x, t);
			x.note(`Requests from the welcome page to the end of setup: ${x.s.asked.length}`);
			x.ok(!/site is busy/i.test(await t.p.textContent("#setup") ?? ""), "the pause message clears");
			await works(x, t, await usual(x, t));
		},
	};
}

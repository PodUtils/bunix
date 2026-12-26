// SPDX-License-Identifier: 0BSD
// Replay a worker report on a real page without contacting a remote host.
//   node app/test/desktop-relay-intent.ts

import { main } from "./case.ts";
import { PROMPT } from "./site.ts";

await main({
	"background-refusal": { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		const report = () => t.p.evaluate(`bunix.session.dispatchEvent(new CustomEvent("net", { detail: {
			t: "net", relay: "none", ways: [], open: 0, sent: 0, received: 0, names: null,
			refused: { host: "background.invalid", port: 443, count: 1 }
		} }))`);
		const prompted = () => t.p.evaluate<boolean, void>("document.getElementById('notice').dataset.id === 'relay' && !document.getElementById('notice').hidden");
		const typedBefore = await t.p.evaluate("bunix.session.typed");
		const noticeBefore = await prompted();
		await report();
		const idleNotice = await prompted();
		await t.type("echo 42");
		await t.waitText(/\n42\n/);
		await report();
		const staleNotice = await prompted();
		const typedAfter = await t.p.evaluate("bunix.session.typed");
		await t.p.click("#s-net");
		const settings = await t.p.evaluate("document.getElementById('d-relay').open");
		console.log(JSON.stringify({ typedBefore, noticeBefore, idleNotice, typedAfter, staleNotice, settings }));
		x.eq({ noticeBefore, idleNotice, staleNotice, settings },
			{ noticeBefore: false, idleNotice: false, staleNotice: false, settings: true },
			"only the click on network status asks for relay settings");
	} },
});

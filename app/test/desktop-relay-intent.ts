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
		await report();
		x.eq(await prompted(), false, "an idle service");
		await t.type("echo 42");
		await t.waitText(/\n42\n/);
		await report();
		const staleNotice = await prompted();
		await t.p.click("#s-net");
		x.eq(await t.p.evaluate("document.getElementById('d-relay').open"), true, "the user asked for network settings");
		x.eq(staleNotice, false, "unrelated typing did not request the old connection");
	} },
});

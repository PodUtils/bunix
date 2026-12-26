// SPDX-License-Identifier: 0BSD
// Check a guest refusal and what the person sees when they open Internet settings.
//   node app/test/desktop-relay-intent.ts

import { main } from "./case.ts";
import { PROMPT } from "./site.ts";

await main({
	"background-refusal": { async run(x) {
		const t = await x.first();
		await t.waitRunning();
		await t.waitText(PROMPT);
		await t.waitFor("bunix.session.net?.relay === 'none'");
		const prompted = () => t.p.evaluate<boolean, void>("document.getElementById('notice').dataset.id === 'relay' && !document.getElementById('notice').hidden");
		const noticeBefore = await prompted();
		const before = await t.p.evaluate<number, void>("bunix.session.net.refused?.count ?? 0");

		// The guest driver opens the socket without sending keys to the page.
		const result = await t.sh("curl --noproxy '*' --connect-timeout 5 -sS https://192.0.2.1:8443/");
		x.eq(result.exitCode, 7, "the guest connection was refused");
		await t.waitFor("bunix.session.net.refused?.host === '192.0.2.1' && bunix.session.net.refused.port === 8443");
		const count = await t.p.evaluate<number, void>("bunix.session.net.refused.count");
		x.ok(count > before, "the network worker counted the guest connection");
		const idleNotice = await prompted();

		await t.type("echo 42");
		await t.waitText(/\n42\n/);
		// Repeat the last worker report, as happens when only byte counts change.
		await t.p.evaluate("bunix.session.dispatchEvent(new CustomEvent('net', { detail: bunix.session.net }))");
		const staleNotice = await prompted();
		await t.p.click("#s-net");
		const settings = await t.p.evaluate("document.getElementById('d-relay').open");
		const detail = await t.p.evaluate<string, void>("document.getElementById('d-relay').innerText");
		const hasTarget = detail.includes("192.0.2.1") && detail.includes("8443");
		console.log(JSON.stringify({ count, noticeBefore, idleNotice, staleNotice, settings, hasTarget }));
		x.eq({ noticeBefore, idleNotice, staleNotice, settings, hasTarget },
			{ noticeBefore: false, idleNotice: false, staleNotice: false, settings: true, hasTarget: true },
			"the guest refusal is visible on request");
	} },
});

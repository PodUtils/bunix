// SPDX-License-Identifier: 0BSD
// Observe a new Firefox profile, then request an HTTP address on the guest loopback interface.
//   node app/test/desktop-firefox-start.ts

import { main } from "./case.ts";
import { linux, readNote, ready, RUN, title, until } from "./desktop-steps.ts";
import { sleep } from "./site.ts";

await main({
	"firefox-start": { async run(x) {
		const t = await linux(x, ["browser"]);
		await t.waitRunning();
		await t.p.click("#m-desktop");
		await ready(t);
		await readNote(t, x);
		const log = "/tmp/bunix-firefox-start";
		await t.must(`${RUN} env MOZ_LOG=nsHttp:3,sync MOZ_LOG_FILE=${log} firefox-esr`);
		await until("the Firefox window", async () => (await title(t)).includes("Firefox"), 300_000);
		await sleep(60_000);
		const firstTitle = await title(t);
		// Keep only the host. URLs can have private query parameters.
		const hosts = async () => (await t.must(`grep -hoE 'uri=https?://[a-zA-Z0-9.-]+' ${log}* | sed 's|.*//||' | sort -u`)).split("\n").filter(Boolean);
		const background = await hosts();
		console.log("Startup hosts:", background.join(", "), "Window:", firstTitle);

		// A command opens this address in the running profile. The HTTP trace must see it
		// even when no server listens there. The startup check needs no outside network.
		await t.must(`${RUN} firefox-esr --new-tab http://127.0.0.1:18080/navigation-check`);
		await until("the explicit HTTP request", async () => (await hosts()).includes("127.0.0.1"), 120_000);
		const unwanted = ["detectportal.firefox.com", "location.services.mozilla.com"];
		x.eq(background.filter((host) => unwanted.includes(host)), [], "unsolicited portal and region checks");
	} },
});

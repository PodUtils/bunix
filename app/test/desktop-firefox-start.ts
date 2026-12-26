// SPDX-License-Identifier: 0BSD
// Observe a new Firefox profile, then navigate to an HTTP server inside Linux.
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

		await t.must("mkdir -p /tmp/firefox-page && echo '<title>Local navigation check</title>' >/tmp/firefox-page/index.html && systemd-run --quiet --unit=firefox-page python3 -m http.server 80 --bind 127.0.0.1 --directory /tmp/firefox-page");
		await t.p.keyboard.press("Control+l");
		await t.p.keyboard.type("127.0.0.1/");
		await t.p.keyboard.press("Enter");
		await until("the local page", async () => (await title(t)).includes("Local navigation check"), 90_000);
		x.ok((await hosts()).includes("127.0.0.1"), "the trace recorded the typed destination");
		const unwanted = ["detectportal.firefox.com", "location.services.mozilla.com"];
		x.eq(background.filter((host) => unwanted.includes(host)), [], "unsolicited portal and region checks");
		x.match(firstTitle, /^Start\b/, "the local start page");
	} },
});

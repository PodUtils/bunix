// SPDX-License-Identifier: 0BSD
// Observe a new Firefox profile, then request an HTTP address on the guest loopback interface.
//   node app/test/desktop-firefox-start.ts

import { main } from "./case.ts";
import { linux, ready, RUN, until } from "./desktop-steps.ts";
import { sleep } from "./site.ts";

await main({
	"firefox-off": { async run(x) {
		const selections = x.s.main.selections ?? [];
		const exclusive = selections.filter(s => s.features.includes("browser")).flatMap(s => s.layers)
			.filter(layer => !selections.some(s => !s.features.includes("browser") && s.layers.includes(layer)));
		x.ok(exclusive.length > 0, "the site offers a Firefox layer");
		const t = await linux(x, [], "light", ["browser"]);
		await t.p.click("#m-desktop");
		await ready(t);
		x.eq(await t.p.evaluate("bunix.record.features.includes('browser')"), false, "the saved browser choice");
		await t.must("! command -v firefox-esr && ! pgrep -x firefox-esr && test ! -e /etc/firefox-esr/web-desktop.js && test ! -e /usr/share/web-desktop/start.html");
		x.eq(exclusive.reduce((bytes, digest) => bytes + x.s.sentOf(digest), 0), 0, "bytes of Firefox layers sent");
	} },
	"firefox-start": { async run(x) {
		const t = await linux(x, ["browser"]);
		await t.waitRunning();
		await t.p.click("#m-desktop");
		await ready(t);
		const log = "/tmp/bunix-firefox-start";
		await t.must(`${RUN} env MOZ_LOG=nsHttp:3,sync MOZ_LOG_FILE=${log} firefox-esr`);
		// The X tree includes the window class even if the page title has no browser name.
		const windows = () => t.must("DISPLAY=:0 xwininfo -root -tree", "user", 10_000);
		await until("a Firefox window", async () => {
			await sleep(1500);
			return /firefox/i.test(await windows());
		}, 300_000).catch(async (error) => {
			const process = await t.sh("pgrep -cx firefox-esr; free -m; ls -l /tmp/bunix-firefox-start* | head -4");
			throw new Error(`${error.message}. Guest processes, memory and trace files: ${process.stdout}`);
		});
		await sleep(60_000);
		// Keep only the host. URLs can have private query parameters.
		const hosts = async () => (await t.must(`grep -hoE 'uri=https?://[a-zA-Z0-9.-]+' ${log}* | sed 's|.*//||' | sort -u`)).split("\n").filter(Boolean);
		const background = await hosts();
		console.log("Startup hosts:", background.join(", "));

		// A command opens this address in the running profile. The HTTP trace must see it
		// even when no server listens there. The startup check needs no outside network.
		await t.must(`${RUN} firefox-esr --new-tab http://127.0.0.1:18080/navigation-check`);
		await until("the explicit HTTP request", async () =>
			(await t.sh(`grep -Fq 'uri=http://127.0.0.1:18080/navigation-check' ${log}*`)).exitCode === 0, 120_000);
		console.log("Observed the explicit loopback request.");
		// A quiet interval alone can also occur with the old layer.
		const defaults = await t.sh("cat /etc/firefox-esr/web-desktop.js");
		const lines = defaults.stdout.split("\n").map(line => line.trim());
		const required = [
			'pref("browser.region.network.url", "");',
			'pref("network.captive-portal-service.enabled", false);',
			'pref("network.connectivity-service.enabled", false);',
		];
		const missing = required.filter(line => !lines.includes(line));
		console.log("Installed startup defaults:", required.length - missing.length, "of", required.length);
		const unwanted = ["detectportal.firefox.com", "location.services.mozilla.com"];
		x.eq({ missing, hosts: background.filter(host => unwanted.includes(host)) },
			{ missing: [], hosts: [] }, "installed Firefox defaults and unsolicited requests");
	} },
});

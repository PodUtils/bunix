#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Does a machine of the public site go on in the new one? The check before a
// deployment that no user loses work (compare.yml, scripts/publish-site.sh):
//
//   node scripts/update-site.mjs NEW_DIR [URL]
//        copies the site at URL (default: https://bunix.ajam.dev/). A new user
//        starts a machine there, writes a file, changes /etc, installs a
//        package, and closes the browser. Then NEW_DIR is at the same address,
//        with the content of the old site beside it, as after a deployment.
//        The user comes back: once with the old page or the new one, then with
//        the new one for certain; turns the machine off and on (it can get a
//        new kernel then); and comes back after a time of quiet.
//        Each time all three things must be there.
//
// CHROME names the browser. It needs playwright-core.
// Exit codes: 0 good, 1 work of the user is lost or the machine does not
// start, 2 the check could not run, 64 usage.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { browser, drop, mirror, newProfile, prompt, root, serve, sleep, TEXT, type, user } from "./site-user.mjs";

const [newDir, url = "https://bunix.ajam.dev/"] = process.argv.slice(2);
if (!newDir || !existsSync(join(newDir, "site.json"))) {
	console.error("usage: update-site.mjs NEW_DIR [URL]");
	process.exit(64);
}
const live = join(root, ".work/live"), say = (text) => console.log(`update-site: ${text}`);

const MAKE = [
	"echo work-of-the-user >~/work.txt",
	"echo 'export UPDATE_TEST=etc-is-there' | sudo tee /etc/profile.d/update-test.sh >/dev/null",
	"mkdir -p /tmp/d/DEBIAN /tmp/d/usr/bin",
	"printf 'Package: update-test\\nVersion: 1\\nArchitecture: all\\nMaintainer: x <x@example.org>\\nDescription: x\\n' >/tmp/d/DEBIAN/control",
	"printf '#!/bin/sh\\necho package-is-there\\n' >/tmp/d/usr/bin/update-test && chmod 755 /tmp/d/usr/bin/update-test",
	"dpkg-deb -b /tmp/d /tmp/d.deb >/dev/null && sudo dpkg -i /tmp/d.deb >/dev/null && sync && echo M$((6*7))M",
];
const LOOK = "clear; cat ~/work.txt; . /etc/profile.d/update-test.sh; echo $UPDATE_TEST; update-test; dpkg-query -W update-test; systemctl is-system-running; echo L$((6*7))L";

/** What the page says of itself. */
const about = (p) => p.evaluate(() => {
	const b = globalThis.bunix, s = b?.session, r = b?.record ?? s?.record;
	return { view: document.body.dataset.view, build: b?.site?.build ?? null, how: s?.how ?? null, why: s?.why ?? null, release: r?.release?.slice?.(0, 12) ?? null };
});

/** One visit: the prompt, all three things, and what `then` does. */
async function visit(server, profile, what, then = async () => {}) {
	return browser(server, profile, async (p) => {
		// A new version of the page can load the page again.
		for (let n = 1; ; n++) try { await prompt(p); break; } catch (e) {
			if (n === 3 || !/navigation|destroyed/.test(e.message)) throw new Error(`${what}: ${e.message.split("\n")[0]}`);
		}
		await type(p, LOOK, "/L42L/");
		const text = await p.evaluate(TEXT), lost = ["work-of-the-user", "etc-is-there", "package-is-there", "update-test\t1"].filter((x) => !text.replace(/ +/g, "\t").includes(x.replace(/ +/g, "\t"))), a = await about(p);
		say(`${what}: ${JSON.stringify(a)}`);
		if (lost.length) throw new Error(`${what}: not there: ${lost.join(", ")}. The screen: ${text.slice(-600)}`);
		await then(p);
		return a;
	});
}

const profile = newProfile();
let server;
try {
	say(`copying ${url}`);
	await mirror(url, live);
	server = await serve(live);
	await user(server, async (p) => {
		for (const c of MAKE.slice(0, -1)) await type(p, `${c}; echo S$((6*7))S; clear`, "/[$#] ?$/");
		await type(p, MAKE.at(-1), "/M42M/");
		say(`the public site: ${JSON.stringify(await about(p))}`);
		await sleep(3000);
	}, profile, true);
	await visit(server, profile, "a visit before the update");
} catch (e) {
	console.error(`update-site: the public site: ${e.stack}`);
	process.exit(2);
}
let code = 0;
try {
	// A deployment has the content and the scripts of the old versions too.
	server.change([resolve(newDir), live]);
	await visit(server, profile, "the first visit after the update", () => sleep(5000));
	await visit(server, profile, "the second visit");
	await visit(server, profile, "off and on", async (p) => {
		await type(p, "sudo poweroff", "/poweroff/");
		await p.waitForFunction("document.body.dataset.view === 'off'", null, { timeout: 120_000 });
		await p.click("#on");
		await prompt(p);
		await type(p, LOOK, "/L42L/");
		say(`after a start: ${JSON.stringify(await about(p))}`);
	});
	await visit(server, profile, "the visit after that", () => sleep(20_000));
	const last = await visit(server, profile, "the last visit");
	const { build } = JSON.parse(await (await fetch(new URL("site.json", server.url))).text());
	if (last.build !== build) throw new Error(`the page is still build ${last.build}, not ${build}`);
	say("a machine of the public site goes on in the new one");
} catch (e) {
	say(`NOT GOOD: ${e.message}`);
	code = 1;
} finally {
	server.stop();
	drop(profile);
}
process.exit(code);

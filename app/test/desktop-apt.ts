// SPDX-License-Identifier: 0BSD
// The package manager belongs to the user too. Run with desktop-later's site.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { begin, textOnly } from "./desktop-later.ts";
import { until } from "./setup-steps.ts";
import type { Tab } from "./site.ts";

const NAME = "setup-test-package";

/** Make a local package in the test guest. Its files stay inside that guest. */
async function make(t: Tab, control = "", script = "true"): Promise<void> {
	await t.must(`set -e
mkdir -p /tmp/test-pkg/DEBIAN
cat >/tmp/test-pkg/DEBIAN/control <<'CONTROL'
Package: ${NAME}
Version: 1
Architecture: all
Maintainer: Test <test@example.org>
Description: Package for the setup test
${control}
CONTROL
printf '%s\\n' '#!/bin/sh' '${script}' >/tmp/test-pkg/DEBIAN/postinst
chmod +x /tmp/test-pkg/DEBIAN/postinst
dpkg-deb --build /tmp/test-pkg /tmp/test.deb`);
}

async function lock(x: Bench): Promise<void> {
	const t = await textOnly(x);
	await make(t, "", "touch /tmp/apt-started; for i in $(seq 180); do [ ! -e /tmp/apt-end ] || exit 0; sleep 1; done; exit 1");
	await t.type("sudo apt-get install -y /tmp/test.deb\n");
	await t.must("for i in $(seq 60); do [ ! -e /tmp/apt-started ] || exit 0; sleep 1; done; exit 1");
	try {
		await begin(x, t, ["desktop"]);
		await until(t, "the user sees which program holds the lock", "document.querySelector('#programs-warn:not([hidden])')?.innerText.includes('(apt-get)')", 30_000);
		x.eq(await t.p.evaluate("bunix.session.record.change ?? null"), null, "the change waits for apt");
	} finally {
		await t.must("touch /tmp/apt-end");
	}
	await until(t, "setup continues", "!!bunix.session.record.change || document.querySelector('#setup').dataset.page === 'ready'", 60_000);
}

async function half(x: Bench): Promise<void> {
	const t = await textOnly(x);
	await make(t, "", "exit 1");
	await t.must("dpkg --unpack /tmp/test.deb");
	x.eq((await t.sh("dpkg --configure " + NAME, "root")).exitCode, 1, "the test package fails to configure");
	x.eq(await t.must(`dpkg-query -W -f '\${db:Status-Abbrev}' ${NAME}`), "iF", "the package is half configured");
	await begin(x, t, ["desktop"]);
	await until(t, "the warning names the unfinished package", `document.querySelector('#programs-warn:not([hidden])')?.innerText.includes('${NAME}')`, 30_000);
}

async function conflict(x: Bench): Promise<void> {
	const t = await textOnly(x);
	await make(t, "Conflicts: bunix-desktop");
	await t.must("dpkg -i /tmp/test.deb");
	await begin(x, t, ["desktop"]);
	await until(t, "apt gives its decision about the conflict", `/remove is disabled|without their removal|^Remv |^Removing ${NAME}/im.test(document.querySelector('#setup-say pre')?.textContent ?? '') || document.querySelector('#setup').dataset.page === 'ready'`, 600_000);
	x.match(String(await t.p.textContent("#setup-say pre")), /remove is disabled|without their removal/i);
	x.eq(await t.must(`dpkg-query -W -f '\${db:Status-Abbrev}' ${NAME}`), "ii", "the user's package stays");
}

/** A removed selection must not become a package that the user asked to keep. */
async function had(x: Bench): Promise<void> {
	const t = await textOnly(x);
	await make(t);
	await t.must(`dpkg -i /tmp/test.deb && echo '${NAME} deinstall' | dpkg --set-selections`);
	x.eq(await t.must(`dpkg-query -W -f '\${db:Status-Abbrev}' ${NAME}`), "ri", "installed and marked for removal");
	await begin(x, t, ["desktop"]);
	const kept = await t.must(`f=/var/lib/bunix/desktop-install/had
for i in $(seq 60); do
	if [ -s "$f" ]; then grep -x dpkg "$f" && { grep -x ${NAME} "$f" || :; }; exit $?; fi
	sleep 1
done
exit 1`);
	x.eq(kept, "dpkg", "only installed selections count");
}

/** A cut download gets one fresh copy. The user can then leave the desktop out. */
async function damaged(x: Bench): Promise<void> {
	const t = await textOnly(x);
	const part = x.s.main.features!.desktop!.own!.part;
	const path = `/c/${part}/bunix-desktop.deb`;
	const file = readFileSync(join(x.s.dir, path));
	const half = file.subarray(0, Math.floor(file.length / 2));
	const first = x.s.options.first;
	let requests = 0;
	x.s.options.first = (req, res, url) => {
		if (url !== path) return first?.(req, res, url) ?? false;
		requests++;
		res.writeHead(200, { "Content-Length": half.length }).end(half);
		return true;
	};
	await begin(x, t, ["desktop"]);
	await until(t, "setup asks about the damaged download", "!!document.querySelector('#setup .trouble:not([hidden]) button')", 60_000);
	x.match(await t.p.textContent("#setup .trouble:not([hidden])"), /downloaded file is damaged or incomplete/);
	x.eq(requests, 2, "one download and one fresh copy");
	await t.p.click("#setup .trouble button:has-text('Continue without')");
	await until(t, "setup finishes without the desktop", "document.querySelector('#setup').dataset.page === 'ready'", 60_000);
	x.eq(await t.must("dpkg-query -W bunix-desktop >/dev/null 2>&1 && echo installed || echo absent"), "absent", "desktop package");
	x.eq(await t.must("cat /home/user/file"), "mine", "the user's file");
}

await main({ had: { run: had }, damaged: { run: damaged }, lock: { run: lock }, half: { run: half }, conflict: { run: conflict } });

// SPDX-License-Identifier: 0BSD
// The package manager belongs to the user too. Run with desktop-later's site.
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
	await make(t, "", "touch /tmp/apt-started; while [ ! -e /tmp/apt-end ]; do sleep 1; done");
	await t.type("sudo apt-get install -y /tmp/test.deb\n");
	await t.must("for i in $(seq 60); do [ ! -e /tmp/apt-started ] || exit 0; sleep 1; done; exit 1");
	try {
		await begin(x, t, ["desktop"]);
		await until(t, "the user sees which program holds the lock", "document.querySelector('#programs-warn:not([hidden])')?.innerText.includes('(apt-get)')", 30_000);
		x.eq(await t.p.evaluate("bunix.record.change ?? null"), null, "the change waits for apt");
	} finally {
		await t.must("touch /tmp/apt-end");
	}
	await until(t, "setup continues", "!!bunix.record.change || document.querySelector('#setup').dataset.page === 'ready'", 60_000);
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
	await until(t, "a choice after apt refuses removal", "!!document.querySelector('#setup .trouble:not([hidden]) button')", 600_000);
	x.match(String(await t.p.textContent("#setup-say pre")), /remove is disabled|without their removal/i);
	x.eq(await t.must(`dpkg-query -W -f '\${db:Status-Abbrev}' ${NAME}`), "ii", "the user's package stays");
}

await main({ lock: { run: lock }, half: { run: half }, conflict: { run: conflict } });

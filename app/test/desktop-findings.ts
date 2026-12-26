// SPDX-License-Identifier: 0BSD
// What can go wrong around the desktop package.
//
//   node test/desktop-findings.ts CASE...
//   byhand         what the user installs with apt between a cut and "Continue" stays when the desktop goes
//   norecord       without the record of what the desktop brought, its removal takes the package only, and says so
//   quota-desktop, quota-program, quota-setup
//                  the browser gives no more room: the page says that, and not that Linux is full
//   quota-update   the same in an update of the desktop of OLD_SITE
//   restart        "Your Linux is restarting" goes when Linux runs again
//   small          add the desktop with 4 GB or less said; limit the browser from outside, as a weak PC:
//                  2 cores, 4 GB, no swap, nothing else beside it (systemd-run --user --scope -p MemoryMax=4G
//                  -p MemorySwapMax=0 taskset -c 4,5 ...). A busy loop beside the test must have its nice value:
//                  at nice 0 beside a test at nice 10 the test got a tenth of a core, and nothing ended in time.
//   cost           measure a return to the same Linux with the desktop off and on
//   tabs, tabs-remove    the Linux moves to another tab during installation or removal
//   site           the site gets a newer build in an installation
//
// It needs the internet for the packages, and a build that has the desktop package.

import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { begin, finish, textOnly } from "./desktop-later.ts";
import { ready as opened } from "./desktop-steps.ts";
import { deployed, newPage, programs } from "./later-steps.ts";
import { leave, open, own, press, text, until } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

const WELL = "sync; cat /home/user/file; sha256sum </home/user/big; dpkg --audit; apt-get check >/dev/null 2>&1 && echo packages";
const one = (s: string) => s.replace(/\s+/g, " ").slice(0, 500);
const said = async (t: Tab) => one(String(await t.p.evaluate("[...document.querySelectorAll('#setup .trouble:not([hidden])')].map((e) => e.innerText).join(' ')")));
const printed = (re: string) => `${re}.test(document.querySelector("#setup-say pre")?.textContent ?? "")`;
const done = (t: Tab) => until(t, "the end", "document.getElementById('setup').dataset.page === 'ready'", 20 * 60_000);
async function asked(x: Bench, t: Tab): Promise<void> {
	for (let i = 1, end = Date.now() + 15 * 60_000; !await t.p.evaluate("!!document.querySelector('#setup .trouble:not([hidden]) button')"); i++) {
		if (i % 60 === 0) x.note(one(String(await t.p.evaluate("document.getElementById('setup').dataset.page + ' | notice: ' + (document.getElementById('notice').hidden ? '' : document.getElementById('notice').innerText) + ' | ' + [...document.querySelectorAll('#setup .trouble:not([hidden]), #setup-say pre')].map((e) => e.textContent.slice(-300)).join(' | ')"))));
		if (Date.now() > end) throw new Error("no question came");
		await sleep(500);
	}
}
const again = (t: Tab) => t.p.click("#setup .trouble:not([hidden]) button:text-is('Try again')");
const cut = (t: Tab) => until(t, "the notice about the cut change", "!document.getElementById('notice').hidden && /still changing your programs/.test(document.getElementById('notice').innerText)", 240_000);
const goOn = (t: Tab) => t.p.click("#notice-buttons button:text-is('Continue')");
const seen = async (t: Tab, re: string) => {
	for (const end = Date.now() + 15 * 60_000; !await t.p.evaluate(printed(re)); await sleep(20)) if (Date.now() > end) throw new Error(`${re} did not come`);
};

async function killed(x: Bench): Promise<Tab> {
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	const t = await open(x, "kill");
	await t.mayStartAnew("the browser died");
	await t.waitRunning();
	return t;
}

async function untick(t: Tab, id: string): Promise<void> {
	await programs(t);
	if (!await t.p.evaluate(`!!document.getElementById('feature-${id}')`)) await t.p.click("#features-all");
	await t.p.click(`#feature-${id}`);
	await t.p.click("#setup button.main");
}

async function byhand(x: Bench): Promise<void> {
	let t = await textOnly(x);
	await begin(x, t, ["desktop"]);
	await seen(t, "/^Get:3/m");
	t = await killed(x);
	await cut(t);
	await t.must("apt-get update -q >/dev/null 2>&1; DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends lxterminal l3afpad >/dev/null 2>&1", "root", 600_000);
	await goOn(t);
	await finish(x, t);
	x.eq(await t.must("apt-mark showmanual lxterminal l3afpad icewm pcmanfm bunix-desktop"), "bunix-desktop\nl3afpad\nlxterminal", "only what was asked for is a choice of the user");
	// Asked for after the installation: apt has it already, as a part of the desktop.
	await t.must("apt-get install -y -q pcmanfm >/dev/null 2>&1", "root", 300_000);
	await untick(t, "desktop");
	await done(t);
	const words = await text(t);
	x.note(`after the removal the page says: ${one(words)}`);
	x.match(words, /Still in Linux, because you installed them yourself: l3afpad, lxterminal(,)? (and )?pcmanfm\./);
	x.eq(await t.must("for p in lxterminal l3afpad pcmanfm icewm bunix-desktop; do dpkg-query -W -f '${db:Status-Abbrev}' $p 2>/dev/null | grep -q '^ii' && echo $p; done; true"), "lxterminal\nl3afpad\npcmanfm", "what stays and what goes");
	x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && echo good"), "good", "the packages");
}

async function norecord(x: Bench): Promise<void> {
	const t = await textOnly(x), good = await t.must(WELL);
	await begin(x, t, ["desktop"]);
	await finish(x, t);
	// An installation that was ended in another way can leave no record.
	await t.must("rm /var/lib/bunix/desktop-brought");
	await untick(t, "desktop");
	await done(t);
	const words = one(await text(t));
	x.note(`after the removal the page says: ${words}`);
	x.match(words, /The programs that came with the desktop are still in Linux, because it has no record of which ones they were\./);
	x.eq(await t.must("for p in icewm pcmanfm bunix-desktop; do dpkg-query -W -f '${db:Status-Abbrev}' $p 2>/dev/null | grep -q '^ii' && echo $p; done; true"), "icewm\npcmanfm", "what stays and what goes");
	// What stayed did not become a choice of the user.
	x.eq(await t.must("apt-mark showmanual icewm pcmanfm"), "", "the marks of apt");
	x.eq(await t.must(WELL), good, "Linux is well");
}

/** The browser gives the site `room` MB more than it has now. */
async function fillUp(x: Bench, t: Tab, room: number): Promise<() => Promise<void>> {
	const cdp = await x.b.ctx.newCDPSession(t.p), origin = new URL(x.s.url).origin;
	const used = await t.p.evaluate("navigator.storage.estimate().then((e) => e.usage)") as number;
	await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: used + room * 1e6 });
	return async () => void await cdp.send("Storage.overrideQuotaForOrigin", { origin });
}

const STALLED = "!document.getElementById('notice').hidden && /drive on this PC is full/.test(document.getElementById('notice').innerText)";
const ASKS = "!!document.querySelector('#setup .trouble:not([hidden]) button')";

/** The page asks, and says what is full. Then the room comes back, and "Try again" ends the work. */
async function full(x: Bench, t: Tab, free: () => Promise<void>, name: string): Promise<void> {
	// A page without drive limits tells Linux nothing: its writes wait, the notice says it, and nothing is asked.
	await until(t, "the page says that there is no room", `${STALLED} || ${ASKS}`, 15 * 60_000);
	if (await t.p.evaluate(STALLED)) {
		x.note(`${name}: ${one(String(await t.p.evaluate("document.getElementById('notice').innerText")))}`);
		x.ok(!/Linux ran out of space/.test(await text(t)), "not said of Linux");
		await free();
		await t.p.click("#notice-buttons button:text-is('Try again')");
		await done(t);
		x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && echo good"), "good", `${name}: the packages`);
		return;
	}
	const words = await said(t);
	x.note(`${name}: ${words}`);
	await (t.p as unknown as { screenshot(o: object): Promise<unknown> }).screenshot({ path: `${process.env.PICTURES ?? x.dir}/${name}.png` });
	x.match(words, /This browser can't give this site any more room.*Free up space on the drive of this PC/);
	x.ok(!/Linux ran out of space/.test(words), words);
	await free();
	await again(t);
	// The disk looks each few seconds for room on the PC, so a question can come once more.
	for (let asks = 0, i = 1, end = Date.now() + 10 * 60_000; await t.p.evaluate("document.getElementById('setup').dataset.page !== 'ready'"); i++) {
		if (i % 30 === 0) x.note(`${name}: after room came back: ${one(String(await t.p.evaluate("[...document.querySelectorAll('#setup .trouble:not([hidden]), #setup-say pre')].map((e) => e.textContent.slice(-250)).join(' | ')")))}`);
		if (Date.now() > end) throw new Error(`${name}: no end after "Try again"`);
		if (i % 5 === 0 && await t.p.evaluate("!!document.querySelector('#setup .trouble:not([hidden]) button')")) {
			x.note(`${name}: asked again: ${await said(t)}`);
			x.ok(++asks < 4, "asked again and again");
			await again(t);
		}
		await sleep(2000);
	}
	x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && echo good"), "good", `${name}: the packages`);
}

const quota = (id: string, room: number) => async (x: Bench) => {
	const t = await textOnly(x), good = await t.must(WELL), free = await fillUp(x, t, room);
	if (id === "desktop") await begin(x, t, [id]);
	else {
		await programs(t);
		await t.p.click("#features-all");
		await t.p.click(`#feature-${id}`);
		await t.p.click("#setup button.main");
	}
	await full(x, t, free, `quota-${id}`);
	x.eq(await t.must(WELL), good, "Linux is well");
};

async function quotaSetup(x: Bench): Promise<void> {
	const t = await open(x);
	await t.p.evaluate(`void bunix.setup.install(bunix.newest, { format: 1, system: "debian", features: [], packages: ["gcc", "g++", "libc6-dev", "golang-go"], settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } })`);
	await until(t, "the programs", "document.getElementById('setup').dataset.page === 'progress' && bunix.record?.setup?.state === 'packages'", 20 * 60_000);
	const free = await fillUp(x, t, 60);
	await full(x, t, free, "quota-setup");
}

/** Set up with a desktop on OLD_SITE, move to the new page, take the offer. */
async function old(x: Bench, run: (t: Tab) => Promise<void>): Promise<void> {
	const was = process.env.OLD_SITE, now = process.env.OUT!;
	if (!was) throw new Error("OLD_SITE: the files of the version before");
	const from = deployed(`${x.dir}-old`, was, was), to = deployed(`${x.dir}-new`, now, now, was), show = new Switch(x, from);
	try {
		await show.to(from);
		let t = await open(x);
		await own(t, "use");
		await t.p.click("#use-desktop");
		await t.p.click("#setup button.main");
		await t.waitFor("document.getElementById('feature-browser')");
		if (await t.p.evaluate("document.getElementById('feature-browser').checked")) await t.p.click("#feature-browser");
		await press(x, t, ["features", "pc", "summary"]);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await t.must("echo mine >/home/user/file; head -c 5000000 /dev/urandom >/home/user/big; chown -R user: /home/user; sync");
		await until(t, "a save", "bunix.session.machine.stats?.saved", 60_000);
		await t.parked();
		await leave(x, t);
		await show.to(to);
		t = await newPage(x, to);
		await until(t, "the offer", "!document.getElementById('notice').hidden && /A newer desktop is ready/.test(document.getElementById('notice').innerText)", 180_000);
		await run(t);
	} finally {
		show.end();
		for (const d of [from, to]) rmSync(d, { recursive: true, force: true });
	}
}

const quotaUpdate = (x: Bench) => old(x, async (t) => {
	const good = await t.must(WELL);
	await programs(t);
	await t.p.click("#desktop-update");
	const free = await fillUp(x, t, Number(process.env.ROOM ?? 25));
	await t.p.click("#setup button.main");
	await full(x, t, free, "quota-update");
	x.eq(await t.must(WELL), good, "files and packages");
	x.match(await t.must("dpkg-query -W -f '${db:Status-Abbrev} ${Version}' bunix-desktop"), /^ii +\d+\+[0-9a-f]{12}$/);
	await t.p.click("#setup button.main");
	await opened(t);
	await t.mayStartAnew("updated");
});

async function restart(x: Bench): Promise<void> {
	const t = await textOnly(x), notice = () => t.p.evaluate("document.getElementById('notice').hidden ? '' : document.getElementById('notice').innerText") as Promise<string>;
	const boot = await t.must("cat /proc/sys/kernel/random/boot_id");
	await t.type("sudo reboot\n");
	await until(t, "the notice of the restart", "!document.getElementById('notice').hidden && /is restarting/.test(document.getElementById('notice').innerText)", 60_000);
	for (const end = Date.now() + 180_000; (await t.sh("cat /proc/sys/kernel/random/boot_id").then((r) => r.stdout.trim() || boot, () => boot)) === boot; await sleep(500)) if (Date.now() > end) throw new Error("Linux did not start again");
	await t.mayStartAnew("the user has restarted");
	await sleep(3000);
	x.ok(!/is restarting/.test(await notice()), await notice());
}

async function small(x: Bench): Promise<void> {
	const t = await textOnly(x), mem = () => t.must("free -m | awk '/Mem/ { print $2, $7 }'"), t0 = Date.now();
	x.note(`MemTotal and available before: ${await mem()} MiB`);
	await begin(x, t, ["desktop"]);
	await done(t);
	x.note(`installed after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
	await t.p.click("#setup button.main");
	await opened(t);
	await t.mayStartAnew("a desktop came to this Linux");
	x.note(`desktop on the page after ${((Date.now() - t0) / 1000).toFixed(0)} s; MemTotal and available: ${await mem()} MiB`);
	x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && echo good; dmesg | grep -ci 'out of memory' || true"), "good\n0", "the packages, and no out of memory");
}

/** Measure both choices with the same profile. Run cost on a measurement machine. */
async function cost(x: Bench): Promise<void> {
	const pack = x.s.main.features!.desktop!.own!.part;
	let t = await textOnly(x);
	x.eq(x.s.sentOf(pack), 0, "no desktop package for text only");
	for (const desktop of [false, true]) {
		if (desktop) {
			await begin(x, t, ["desktop"]);
			await finish(x, t);
		}
		await t.parked();
		await leave(x, t);
		await x.browser();
		const browserMiB = () => x.b.processes().reduce((total, p) => total + p.own, 0);
		const emptyMiB = browserMiB(), sent = x.s.bytes, start = performance.now();
		t = await open(x);
		await t.waitRunning();
		if (desktop) await opened(t);
		else await t.waitText(PROMPT);
		const readyMs = Math.round(performance.now() - start);
		await sleep(5000);
		const aboveEmpty = Math.round(browserMiB() - emptyMiB);
		const used = await t.must("df -Pk / | awk 'NR == 2 {print $3}'");
		x.note(`Desktop ${desktop ? "on" : "off"}: ${readyMs} ms from opening the page, ${x.s.bytes - sent} site bytes on return, ${aboveEmpty} MiB above the empty browser, ${used} KiB used in Linux`);
		x.eq(await t.must("cat /home/user/file"), "mine", "the user's file on return");
		if (!desktop) {
			x.eq(x.s.sentOf(pack), 0, "no package on return to text only");
			x.eq(await t.must("pgrep -x icewm || true"), "", "no desktop process");
		}
	}
}

async function tabs(x: Bench, removing = false): Promise<void> {
	const a = await textOnly(x), good = await a.must(WELL);
	await begin(x, a, ["desktop"]);
	if (removing) {
		await finish(x, a);
		await a.must("apt-mark manual lxterminal");
		await untick(a, "desktop");
		await seen(a, "/^Removing /m");
	} else await seen(a, "/Unpacking icewm/");
	const b = await x.tab();
	await b.p.click("text=Move to this tab");
	await b.waitRunning();
	await cut(b);
	const words = one(String(await b.p.evaluate("document.getElementById('notice').innerText")));
	x.note(`the notice in the new tab: ${words}`);
	x.match(words, /when your Linux moved to another tab\./);
	x.ok(!/page closed/.test(words), words);
	await goOn(b);
	await done(b);
	x.eq(await b.must(WELL), good, "Linux is well");
	if (removing) {
		x.eq(await b.must("apt-mark showmanual lxterminal icewm pcmanfm"), "lxterminal", "the user's manual selection");
		x.eq(await b.must("dpkg-query -W -f '${db:Status-Abbrev} ${Package}\\n' bunix-desktop lxterminal icewm pcmanfm 2>/dev/null | awk '$1 == \"ii\" {print $2}'"), "lxterminal", "only the chosen program stays");
		x.match(await text(b), /Still in Linux, because you installed them yourself: lxterminal\./);
		// A later package with the same name is a new choice of the user.
		await b.must(`set -e
mkdir -p /tmp/local-pkg/DEBIAN
printf 'Package: icewm\\nVersion: 1\\nArchitecture: all\\nMaintainer: Test <test@example.org>\\nDescription: Local package\\n' >/tmp/local-pkg/DEBIAN/control
dpkg-deb -b /tmp/local-pkg /tmp/local.deb
dpkg -i /tmp/local.deb`);
		x.eq(await b.must("apt-mark showmanual icewm"), "icewm", "the package installed by hand is manual");
	}
}

async function site(x: Bench): Promise<void> {
	const now = process.env.OUT!, from = deployed(`${x.dir}-old`, now, now), to = deployed(`${x.dir}-new`, now, now), show = new Switch(x, from);
	try {
		// The newer site has another page and another service worker.
		execFileSync(process.execPath, [join(import.meta.dirname, "../../scripts/label-testing.mjs"), join(to, "index.html")]);
		await show.to(from);
		const t = await textOnly(x), good = await t.must(WELL);
		await begin(x, t, ["desktop"]);
		await seen(t, "/^Get:3/m");
		await show.to(to);
		await finish(x, t);
		x.eq(await t.must(WELL), good, "Linux is well");
		await leave(x, t);
		await newPage(x, to);
	} finally {
		show.end();
		for (const d of [from, to]) rmSync(d, { recursive: true, force: true });
	}
}

await main({ byhand: { run: byhand }, norecord: { run: norecord }, "quota-desktop": { run: quota("desktop", 120) }, "quota-program": { run: quota("code", 40) }, "quota-setup": { run: quotaSetup }, "quota-update": { run: quotaUpdate }, restart: { run: restart }, small: { run: small }, cost: { run: cost }, tabs: { run: tabs }, "tabs-remove": { run: (x) => tabs(x, true) }, site: { run: site } });

// SPDX-License-Identifier: 0BSD
// A removal of programs that is cut is finished, and "finished" is what dpkg
// shows. Office is removed from a new Linux and the browser dies at a moment
// of dpkg, or another tab takes the Linux over.
//
//   node test/cut-change.ts [kill2] [kill12] [kill20] [tab] [pending]
//   kill2     cut at the 2nd "Removing" of dpkg, and again during the repair
//   kill12, kill20   cut later
//   tab       another tab takes over during the removal
//   pending   the same cut with OLD_SITE, and the new page comes before "Continue".
//             Packages that the old cut left queued for removal can stay (ri): the
//             page cannot know who queued them, so it must name each one
//   pending-busy   as pending, and Linux's own repair takes the lock of dpkg
//             at the moment of "Continue"
//   store     the browser takes no more in a first setup: the page says it, and goes on after room
//             (needs the internet for the packages)

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readSite, Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { leave, open, own, page, ready, text, until } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

const IDLE = "n=0; while pgrep -x 'dpkg|apt|apt-get' >/dev/null && [ $n -lt 200 ]; do sleep 1; n=$((n+1)); done";
const STATE = `${IDLE}
echo "half=$(dpkg-query -W -f '\${db:Status-Abbrev}\\n' | grep -vcE '^([ih]i|.[nc])')"
echo "office=$(dpkg-query -W -f '\${db:Status-Abbrev}\\n' libreoffice-writer libreoffice-calc libreoffice-gtk3 2>/dev/null | grep -c '^ii')"
apt-get check >/dev/null 2>&1 && echo apt=ok || echo apt=BAD`;
const state = async (x: Bench, t: Tab, when: string) => {
	const s = (await t.sh(STATE, "root", 600_000)).stdout.trim().replace(/\n/g, " ");
	x.note(`${when}: ${s}; record ${await t.p.evaluate("JSON.stringify([bunix.record.features, !!bunix.record.change])")}`);
	return s;
};

/** A first setup with Office. */
async function install(x: Bench, t: Tab): Promise<void> {
	await own(t, "features");
	await t.p.click("#feature-office");
	for (const p of ["features", "pc", "summary"]) {
		x.eq(await page(t), p, "the page");
		await t.p.click("#setup button.main");
	}
	await ready(x, t);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo mine >/home/user/file; sync");
}

/** Untick Office, apply, and wait for the k-th "Removing" line of dpkg. */
async function removing(t: Tab, k: number): Promise<void> {
	await t.p.click("#m-more");
	await t.p.click("[data-do=programs]");
	await until(t, "the list", "document.getElementById('setup').dataset.page === 'features'", 30_000);
	await t.p.click("#feature-office");
	await t.p.click("#setup button.main");
	const seen = new Set<string>();
	for (const end = Date.now() + 10 * 60_000; seen.size < k; await sleep(10)) {
		for (const l of await t.p.evaluate("(document.querySelector('#setup-say pre')?.textContent ?? '').split('\\n').filter(l => /^Removing /.test(l))") as string[]) seen.add(l);
		if (await page(t) === "ready" || Date.now() > end || await t.p.evaluate("!!document.querySelector('#setup .trouble:not([hidden]) button')")) throw new Error(`no cut: ${seen.size} lines. ${await text(t)}`);
	}
}

async function killed(x: Bench): Promise<Tab> {
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	const t = await open(x, "kill");
	await t.mayStartAnew("the browser died");
	await t.waitRunning();
	return t;
}

// A package that waits to be configured, and takes 30 s for it. Linux's own repair
// configures it and holds the lock of dpkg meanwhile.
const SLOW = `set -eu
d=$(mktemp -d)
mkdir "$d/DEBIAN"
printf '%s\\n' 'Package: zz-slow' 'Version: 1' 'Architecture: all' 'Maintainer: Test <test@example.invalid>' 'Description: test' >"$d/DEBIAN/control"
printf '%s\\n' '#!/bin/sh' 'sleep 30' >"$d/DEBIAN/postinst"
chmod 755 "$d/DEBIAN/postinst"
dpkg-deb --build "$d" /tmp/zz-slow.deb >/dev/null
${IDLE}
dpkg --unpack /tmp/zz-slow.deb >/dev/null
systemctl start --no-block guest-repair.service
n=0
until pgrep -f 'zz-slow[.]postinst' >/dev/null; do n=$((n+1)); [ $n -lt 150 ] || exit 1; sleep 1; done`;

/** "Continue" comes after the repair. Then the page must say what is true. */
async function goOn(x: Bench, t: Tab, r10 = false, busy = false): Promise<void> {
	await until(t, "the notice", "!document.getElementById('notice').hidden && /still changing/.test(document.getElementById('notice').innerText)", 10 * 60_000);
	// What is queued for removal before "Continue": nothing else may be queued after it.
	const queued = r10 ? (await t.must("dpkg-query -W -f '${db:Status-Want} ${binary:Package}\\n' | awk '$1 == \"deinstall\" {print $2}'")).split("\n") : [];
	if (busy) await t.must(SLOW, "root", 200_000);
	await t.p.click("#notice-buttons button:text-is('Continue')");
	if (busy) await until(t, "the words of the wait", "document.getElementById('setup').innerText.includes('Linux is repairing its programs first.')", 25_000);
	await until(t, "the end or a refusal", "document.getElementById('setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')", 15 * 60_000);
	x.note(String(await t.p.evaluate("bunix.log.slice(-8).join('\\n')")));
	const result = await text(t);
	if (!result.includes("Program changes finished")) {
		x.note(await t.must("dpkg-query -W -f '${db:Status-Abbrev} ${binary:Package}\\n' | awk '$1 !~ /^([ih]i|.[nc])$/'"));
		x.note(String(await t.p.evaluate("document.querySelector('#setup-say pre')?.textContent?.slice(-2000) ?? ''")));
	}
	x.match(result, /Program changes finished/);
	if (!r10) return gone(x, t, "after Continue");
	x.note("the page: " + result);
	await t.p.screenshot({ path: `${process.env.PICTURES ?? x.dir}/pending-page.png`, fullPage: true });
	const rows = (await t.must("dpkg-query -W -f '${db:Status-Abbrev} ${binary:Package}\\n' | awk '$1 !~ /^([ih]i|.[nc])$/ {print $1, $2}'")).split("\n").filter(Boolean).map((l) => l.split(" "));
	x.note(`${rows.length} packages stay queued: ${rows.map((r) => r.join(" ")).join(", ")}`);
	x.eq(rows.filter(([status]) => status !== "ri"), [], "only queued, installed packages are left");
	x.eq(rows.filter(([, name]) => !queued.includes(name!)), [], "each was queued before Continue");
	const log = String(await t.p.evaluate("bunix.log.join('\\n')"));
	x.eq(rows.filter(([, name]) => !log.includes(name!)), [], "the log names each");
	if (rows.length) x.match(result, /Some of its parts stayed, because Linux can't tell whether you still need them/);
	x.eq(rows.filter(([, name]) => result.includes(name!)), [], "no technical names on the page");
	await gone(x, t, "after Continue", rows.length);
}

async function gone(x: Bench, t: Tab, when: string, queued = 0): Promise<void> {
	x.eq(await state(x, t, when), `half=${queued} office=0 apt=ok`, when);
	x.eq(await t.p.evaluate("[bunix.record.features.toSorted(), bunix.record.change ?? null]"), [["browser", "desktop"], null], "the record");
	x.eq(await t.must("cat /home/user/file"), "mine", "the file of the user");
}

const cut = (k: number, twice = false) => async (x: Bench) => {
	let t = await open(x);
	await install(x, t);
	await removing(t, k);
	t = await killed(x);
	// On a slow PC the removal can end before the browser is dead. Then Linux
	// must show it as done: a record that was lost beside a half removed program
	// fails here.
	if (!await t.p.evaluate("!!bunix.session.record.change")) {
		await gone(x, t, "NOT CUT, the removal had ended before the browser was dead");
		return;
	}
	if (twice) {
		await until(t, "Continue", "/still changing/.test(document.getElementById('notice').innerText)", 60_000);
		// Hold the apt call of the page, and no other, inside its dpkg hook.
		await t.must(`echo 'DPkg::Pre-Invoke { "if grep -q Status-Fd /proc/$PPID/cmdline && test ! -e /home/user/repair-cut; then touch /home/user/repair-cut; sync; sleep 30; fi"; };' >/etc/apt/apt.conf.d/99-test-cut; sync`);
		await t.p.click("#notice-buttons button:text-is('Continue')");
		// The page waits up to 180 s for Linux's own repair before its apt call.
		const t0 = Date.now(), over = "document.getElementById('setup').dataset.page === 'ready' || !!document.querySelector('#setup .trouble:not([hidden]) button')";
		let inside = false;
		while (!inside && Date.now() - t0 < 300_000 && !await t.p.evaluate(over)) {
			inside = (await t.sh("test -e /home/user/repair-cut && pgrep -x apt-get >/dev/null && echo yes", "root", 60_000)).stdout.trim() === "yes";
			if (!inside) await sleep(1000);
		}
		const after = `${Math.round((Date.now() - t0) / 1000)} s after Continue`;
		if (!inside) {
			x.note(`no second cut: the page came to its end ${after}`);
			x.match(await text(t), /Program changes finished/);
			await gone(x, t, "after Continue");
			return;
		}
		x.eq(await t.p.evaluate("bunix.session.machine.sync()"), true, "the second cut reached disk");
		x.note(`second cut inside the resumed apt call, ${after}`);
		t = await killed(x);
	}
	await goOn(x, t);
};

async function tab(x: Bench): Promise<void> {
	const t = await open(x);
	await install(x, t);
	await removing(t, 5);
	const b = await x.tab();
	await b.p.click("text=Move to this tab");
	await b.waitRunning();
	await goOn(x, b);
}

/** The files of a site as links, with the content of the others, as a host keeps it. */
function site(out: string, files: string, ...content: string[]): string {
	const now = process.env.OUT!;
	rmSync(out, { recursive: true, force: true });
	mkdirSync(join(out, "c"), { recursive: true });
	for (const f of readdirSync(files)) if (f !== "c") cpSync(join(files, f), join(out, f), { recursive: true });
	for (const f of ["config.json", "relay.json"]) if (existsSync(join(now, f))) copyFileSync(join(now, f), join(out, f));
	for (const from of content) for (const d of readdirSync(join(from, "c"))) if (!existsSync(join(out, "c", d))) symlinkSync(join(from, "c", d), join(out, "c", d), "junction");
	return out;
}

/** Resume a saved removal from the old page. */
const pending = (busy: boolean) => async (x: Bench) => {
	const now = process.env.OUT!, old = process.env.OLD_SITE;
	if (!old) throw new Error("OLD_SITE: the files of the version before");
	const from = site(`${x.dir}-old`, old, old), to = site(`${x.dir}-new`, now, now, old), show = new Switch(x, from);
	try {
		await x.b.close();
		await show.to(from);
		await x.browser();
		let t = await open(x);
		await install(x, t);
		await removing(t, 2);
		t = await killed(x);
		x.note(`cut with build ${await t.p.evaluate("bunix.site.build")}`);
		const broken = await state(x, t, "with the version before");
		x.ok(broken !== "half=0 office=0 apt=ok", "the version before has left it broken");
		await t.p.evaluate("bunix.session.machine.sync()");
		await until(t, "a save", "bunix.session.machine.stats?.saved", 60_000);
		await leave(x, t);
		await show.to(to);
		for (let i = 0; ; i++) {
			await x.browser();
			t = await open(x);
			await t.waitRunning();
			if (await t.p.evaluate("bunix.site.build") === readSite(to).site.build) break;
			x.ok(i < 4, "the new page comes");
			for (const end = Date.now() + 60_000; Date.now() < end && !await t.p.evaluate("navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)"); await sleep(100));
			await leave(x, t);
		}
		await goOn(x, t, true, busy);
		x.eq(await t.must("apt-get -s install ripgrep >/dev/null 2>&1; apt-get check >/dev/null && echo good"), "good", "apt answers");
	} finally {
		show.end();
	}
};

async function store(x: Bench): Promise<void> {
	const t = await open(x);
	await t.p.evaluate(`void bunix.setup.install(bunix.newest, { format: 1, system: "debian", features: [], packages: ["gcc", "g++", "libc6-dev", "golang-go"], settings: { name: "", title: "", language: "en-US", keyboard: "us", zone: "Etc/UTC", memoryMiB: null, diskGiB: null } })`);
	await until(t, "the programs", "document.getElementById('setup').dataset.page === 'progress' && bunix.record?.setup?.state === 'packages'", 20 * 60_000);
	const cdp = await x.b.ctx.newCDPSession(t.p), origin = new URL(x.s.url).origin;
	const used = await t.p.evaluate("navigator.storage.estimate().then((e) => e.usage)") as number;
	await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: used + 60e6 });
	const asked = "!!document.querySelector('#setup .trouble:not([hidden]) button')", t0 = Date.now();
	for (const end = t0 + 8 * 60_000; !await t.p.evaluate(asked); await sleep(500)) x.ok(Date.now() < end, `no question came: ${await text(t)}`);
	x.note(`the question ${Math.round((Date.now() - t0) / 1000)} s after the store had 60 MB left: ${await t.p.evaluate("document.querySelector('#setup .trouble').innerText")}`);
	x.match(await t.p.evaluate("document.querySelector('#setup .trouble').innerText") as string, /This browser can't give this site any more room/);
	await cdp.send("Storage.overrideQuotaForOrigin", { origin });
	for (const end = Date.now() + 15 * 60_000; await page(t) !== "ready"; await sleep(2000)) {
		x.ok(Date.now() < end, `no end: ${await text(t)}`);
		await t.p.evaluate("document.querySelector('#setup .trouble:not([hidden]) button')?.click()");
	}
	await t.p.click("#setup button.main");
	await t.waitRunning();
	x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && gcc --version >/dev/null && echo good"), "good", "the packages");
}

await main({ kill2: { run: cut(2, true) }, kill12: { run: cut(12) }, kill20: { run: cut(20) }, tab: { run: tab }, pending: { run: pending(false) }, "pending-busy": { run: pending(true) }, store: { run: store } });
process.exit(0);

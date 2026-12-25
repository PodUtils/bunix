// SPDX-License-Identifier: 0BSD
// A Linux with text only gets a desktop later, as a package in the same Linux.
//
//   node test/desktop-later.ts [CASE...]
//   light, dark  what opens looks as setup shows it, on a light page and on a dark one
//   remove       the desktop goes again: its programs, its files and the room; what the user has chosen stays
//   cuts         the browser is killed at many moments of the installation: Linux is well, and the installation goes on
//   old          the same in a Linux that the version OLD_SITE has made
//
// It needs the internet for the packages, and a build whose layers have the package beside them.

import { rmSync } from "node:fs";
import { Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { asInSetup } from "./desktop-picture.ts";
import { ready as opened } from "./desktop-steps.ts";
import { deployed, newPage, programs } from "./later-steps.ts";
import { leave, open, own, page, ready, text, until } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

type Theme = "light" | "dark";
/** Not those that are gone and have left their settings in /etc. */
const INSTALLED = "dpkg-query -W -f '${db:Status-Abbrev} ${Package}\\n' | awk '$1 ~ /^.i/ { print $2 }' | sort";
/** All that a cut must never touch, and what makes a system one that works. */
const WELL = "sync; cat /home/user/file; sha256sum </home/user/big; dpkg --audit; apt-get check >/dev/null 2>&1 && echo packages; systemctl is-system-running --wait";

async function textOnly(x: Bench, colorScheme: Theme = "light"): Promise<Tab> {
	const t = await open(x);
	await (t.p as unknown as { emulateMedia(o: object): Promise<void> }).emulateMedia({ colorScheme });
	await own(t, "summary", "terminal");
	await t.p.click("#setup button.main");
	await ready(x, t);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.waitText(PROMPT);
	await t.must("echo mine >/home/user/file; head -c 5000000 /dev/urandom >/home/user/big; chown user: /home/user/file /home/user/big; sync");
	return t;
}

/** The user ticks these, reads what it costs, and applies it. */
async function begin(x: Bench, t: Tab, ids: string[]): Promise<void> {
	await programs(t);
	await t.p.click("#features-all");
	for (const id of ids) if (!await t.p.evaluate(`document.getElementById("feature-${id}").checked`)) await t.p.click(`#feature-${id}`);
	x.match(await text(t), /Adds Desktop.* That downloads about \d+ MB and needs about [\d.]+ [MG]B on the drive\. The desktop needs 768 MB of memory, and Linux restarts once to open it\./);
	await t.p.click("#setup button.main");
}

async function finish(x: Bench, t: Tab): Promise<void> {
	await until(t, "the end of the installation", "document.getElementById('setup').dataset.page === 'ready'", 20 * 60_000);
	x.match(await text(t), /The desktop is installed\. To open it, Linux has to restart once\./);
	await t.p.click("#setup button.main");
	await opened(t);
	await t.mayStartAnew("a desktop came to this Linux");
}

async function add(x: Bench, t: Tab, ids: string[]): Promise<void> {
	const t0 = Date.now();
	await begin(x, t, ids);
	await finish(x, t);
	x.note(`${ids.join(", ")}: ${((Date.now() - t0) / 1000).toFixed(0)} s from the click to the desktop on the page`);
	x.eq((await t.must("cat /home/user/file")), "mine", "the file of the user");
}

const looks = (theme: Theme) => (x: Bench) => asInSetup(x, theme, async () => {
	const t = await textOnly(x, theme);
	await add(x, t, ["desktop", "browser", "writer", "calc"]);
	return t;
});

async function remove(x: Bench): Promise<void> {
	const t = await textOnly(x), room = async () => Number(await t.must("apt-get clean; sync; df -Pm / | awk 'NR == 2 { print $3 }'"));
	// A program that the desktop needs too, but the user wanted it before. And one that they install by hand.
	await t.must("apt-get update -q >/dev/null 2>&1; DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends fonts-dejavu-core sl >/dev/null 2>&1; apt-get clean");
	await t.must("mkdir -p /var/lib/bunix /usr/share/icons/bunix-local; echo mine >/var/lib/bunix/keep; echo custom >/usr/share/icons/bunix-local/icon-theme.cache");
	const had = await t.must(INSTALLED), used = await room();
	await add(x, t, ["desktop"]);
	const full = await room();
	await programs(t);
	if (!await t.p.evaluate("!!document.getElementById('feature-desktop')")) await t.p.click("#features-all");
	await t.p.click("#feature-desktop");
	await t.p.click("#setup button.main");
	await until(t, "the end of the removal", "document.getElementById('setup').dataset.page === 'ready'", 10 * 60_000);
	x.ok(!/Still installed/.test(await text(t)), await text(t));
	await t.p.click("#setup button.main");
	// Another package recommends this small one (60 KB), so apt keeps it.
	x.eq((await t.must(INSTALLED)).replace("liblocale-gettext-perl\n", ""), had.replace("liblocale-gettext-perl\n", ""), "the packages are those of before");
	const left = await room();
	x.note(`on the drive: ${used} MB before, ${full} MB with the desktop, ${left} MB after it`);
	x.note(`the largest new files: ${(await t.must("find / -xdev -newer /home/user/file -type f -size +500k -printf '%k KB %p\\n' 2>/dev/null | sort -rn | head -12")).split("\n").join("; ")}`);
	// The log of Linux grows meanwhile, and udev keeps a table (13 MB) that the first new device description has made it write.
	x.ok(left - used < 60, `the room is free again: ${used} MB before, ${left} MB now`);
	x.eq(await t.must("ls /usr/share/bunix /usr/lib/podos/web-desktop-agent /var/lib/bunix/desktop-install 2>/dev/null | wc -l"), "0", "files of ours");
	x.eq(await t.must("cat /usr/share/icons/bunix-local/icon-theme.cache"), "custom", "the local icon theme stays");
	x.eq(await t.must("cat /var/lib/bunix/keep"), "mine", "unrelated files stay");
	x.eq(await t.p.evaluate("[bunix.record.features, document.getElementById('m-desktop').checkVisibility()]"), [[], false], "the record, and the button of the desktop");
	x.match(await t.must(WELL), /^mine\n[^]*\npackages\nrunning$/);
}

/** Moments of the installation, by what Linux says at them. */
const MOMENTS: [string, string][] = [
	["the download", "/^Get:3/m"], ["the unpacking", "/Unpacking icewm/"], ["the settings", "/Setting up libgtk/"], ["our package, unpacked", "/Unpacking bunix-desktop|Preparing to unpack package.deb/"], ["our package, set up", "/Setting up bunix-desktop/"],
];

async function cuts(x: Bench): Promise<void> {
	let t = await textOnly(x);
	const good = await t.must(WELL);
	await begin(x, t, ["desktop"]);
	for (const [name, re] of MOMENTS) {
		for (const end = Date.now() + 15 * 60_000; ; await sleep(20)) {
			const [is, there] = await t.p.evaluate(`[document.getElementById("setup").dataset.page, ${re}.test(document.querySelector("#setup-say pre")?.textContent ?? "")]`) as [string, boolean];
			if (there) break;
			if (is === "ready" || Date.now() > end) throw new Error(`${name} did not come: ${is}`);
		}
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await open(x, "kill");
		await t.mayStartAnew("the browser died in an installation");
		await t.waitRunning();
		// The terminal is there, and the files, whatever state the packages are in.
		x.eq(await t.must("cat /home/user/file; sha256sum </home/user/big"), good.split("\n").slice(0, 2).join("\n"), `the files after a kill in: ${name}`);
		// The page puts the packages in order first, and other notices can come before.
		await until(t, "the notice about the cut change", "!document.getElementById('notice').hidden && /still changing your programs/.test(document.getElementById('notice').innerText)", 180_000);
		x.note(`killed in ${name}: ${(await t.must("dpkg --audit | grep -c '^ ' || true")).trim()} packages not finished then`);
		// What the user can do without going on: the package manager works.
		const apt = await t.sh("apt-get install -y -q --no-install-recommends sl >/dev/null 2>/tmp/said && apt-get remove -y -q sl >/dev/null 2>&1; e=$?; cat /tmp/said; exit $e", "root", 300_000);
		x.note(`apt by hand after that: ${apt.exitCode === 0 ? "works" : `exit ${apt.exitCode}: ${apt.stdout.replace(/\s+/g, " ").slice(0, 200)}`}`);
		x.eq(apt.exitCode, 0, `apt works before Continue after a cut during ${name}: ${apt.stdout.slice(-200)}`);
		await t.p.click("#notice-buttons button:text-is('Continue')");
	}
	await finish(x, t);
	x.eq(await t.must(WELL), good, "Linux is well");
}

async function old(x: Bench): Promise<void> {
	const was = process.env.OLD_SITE, now = process.env.OUT!;
	if (!was) throw new Error("OLD_SITE: the files of the version before");
	const from = deployed(`${x.dir}-old`, was, was), to = deployed(`${x.dir}-new`, now, now, was), show = new Switch(x, from);
	try {
		await show.to(from);
		let t = await textOnly(x);
		await until(t, "a save", "bunix.session.machine.stats?.saved", 60_000);
		await leave(x, t);
		await show.to(to);
		t = await newPage(x, to);
		await add(x, t, ["desktop"]);
		x.eq(await t.p.evaluate("bunix.record.features"), ["desktop"], "the record");
	} finally {
		show.end();
		for (const d of [from, to]) rmSync(d, { recursive: true, force: true });
	}
}

await main({ light: { run: looks("light") }, dark: { run: looks("dark") }, remove: { run: remove }, cuts: { run: cuts }, old: { run: old } });

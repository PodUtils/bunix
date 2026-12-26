// SPDX-License-Identifier: 0BSD
// A Linux with text only gets a desktop later, as a package in the same Linux.
//
//   node test/desktop-later.ts [CASE...]
//   light, dark  what opens looks as setup shows it, on a light page and on a dark one
//   remove       the desktop goes again: its programs, its files and the room; what the user has chosen stays
//   cuts, cuts-settings, cuts-end
//                the browser is killed at many moments of the installation: Linux is well, and the installation goes on
//   readd        the desktop button comes back after removal and addition in one visit
//   rollback     a desktop added to an r10 Linux stays visible after r10 opens its list
//   old          the same in a Linux that the version OLD_SITE has made
//   tab, line, full   as cuts, with a closed tab, a lost line and a full drive in Linux
//   update       a Linux with the desktop of OLD_SITE (a layer) gets the newer one
//   update-cut   the same, and the browser is killed while the new files are unpacked
//
// It needs the internet for the packages, and a build whose layers have the package beside them.

import { rmSync } from "node:fs";
import { Switch } from "./builds.ts";
import { main, type Bench } from "./case.ts";
import { asInSetup } from "./desktop-picture.ts";
import { ready as opened, SCREEN } from "./desktop-steps.ts";
import { deployed, newPage, programs } from "./later-steps.ts";
import { leave, open, own, page, press, ready, text, until } from "./setup-steps.ts";
import { PROMPT, sleep, type Tab } from "./site.ts";

type Theme = "light" | "dark";
/** Not those that are gone and have left their settings in /etc. */
const INSTALLED = "dpkg-query -W -f '${db:Status-Abbrev} ${Package}\\n' | awk '$1 ~ /^.i/ { print $2 }' | sort";
/** All that a cut must never touch, and what makes a system one that works. */
const WELL = "sync; cat /home/user/file; sha256sum </home/user/big; dpkg --audit; apt-get check >/dev/null 2>&1 && echo packages; systemctl is-system-running --wait";

export async function textOnly(x: Bench, colorScheme: Theme = "light"): Promise<Tab> {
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
export async function begin(x: Bench, t: Tab, ids: string[]): Promise<void> {
	// A PC with 4 GB or less hears one more sentence, and can go on.
	await t.p.evaluate("Object.defineProperty(navigator, 'deviceMemory', { value: 4, configurable: true })");
	await programs(t);
	await t.p.click("#features-all");
	for (const id of ids) if (!await t.p.evaluate(`document.getElementById("feature-${id}").checked`)) await t.p.click(`#feature-${id}`);
	x.match(await text(t), /Adds Desktop.* That downloads about \d+ MB and needs about [\d.]+ [MG]B on the drive\. The desktop needs 768 MB of memory, and Linux restarts once to open it\./);
	x.match(await text(t), /This PC has little memory\. Close other tabs and programs while you use the desktop\./);
	await (t.p as unknown as { screenshot(o: object): Promise<unknown> }).screenshot({ path: `${process.env.PICTURES ?? x.dir}/add-desktop-small-pc.png` });
	const p = t.p as unknown as { screenshot(o: object): Promise<unknown>; setViewportSize(s: object): Promise<void>; viewportSize(): { width: number; height: number } | null }, was = p.viewportSize();
	await p.setViewportSize({ width: 390, height: 740 });
	await sleep(500);
	await p.screenshot({ path: `${process.env.PICTURES ?? x.dir}/add-desktop-phone.png` });
	if (was) await p.setViewportSize(was);
	await t.p.click("#setup button.main");
}

export async function finish(x: Bench, t: Tab): Promise<void> {
	await until(t, "the end of the installation", "document.getElementById('setup').dataset.page === 'ready'", 20 * 60_000);
	x.match(await text(t), /The desktop is installed\. To open it, Linux has to restart once\./);
	await t.p.click("#setup button.main");
	await opened(t);
	await t.mayStartAnew("a desktop came to this Linux");
	// The notice of the restart goes when Linux runs again.
	await until(t, "no word of a restart any more", "document.getElementById('notice').hidden || !/is restarting/.test(document.getElementById('notice').innerText)", 30_000);
}

async function add(x: Bench, t: Tab, ids: string[]): Promise<void> {
	const t0 = Date.now();
	await begin(x, t, ids);
	await finish(x, t);
	x.note(`${ids.join(", ")}: ${((Date.now() - t0) / 1000).toFixed(0)} s from the click to the desktop on the page`);
	x.eq((await t.must("cat /home/user/file")), "mine", "the file of the user");
	for (const [id, program] of [["browser", "firefox-esr"], ["writer", "libreoffice-writer"], ["calc", "libreoffice-calc"]] as const) if (ids.includes(id)) x.eq(await t.must(`dpkg-query -W -f '\${db:Status-Abbrev}' ${program}`), "ii", `${id} is there`);
}

const looks = (theme: Theme) => (x: Bench) => asInSetup(x, theme, async () => {
	const t = await textOnly(x, theme);
	await add(x, t, ["desktop", "browser", "writer", "calc"]);
	return t;
});

async function remove(x: Bench, readd = false): Promise<void> {
	const t = await textOnly(x), room = async () => Number(await t.must("apt-get clean; sync; df -Pm / | awk 'NR == 2 { print $3 }'"));
	const desktop = x.s.main.features!.desktop!;
	x.eq(x.s.sentOf(desktop.own!.part), 0, "a text-only install downloads no desktop package");
	if (desktop.layer) x.eq(x.s.sentOf(desktop.layer), 0, "a text-only install downloads no desktop layer");
	x.eq(await t.must("ps -e -o comm= | grep -Ex 'icewm|pcmanfm|Xorg|Xvfb' || true"), "", "no desktop processes in the text Linux");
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
	if (readd) {
		await begin(x, t, ["desktop"]);
		await until(t, "the desktop is back", "document.getElementById('setup').dataset.page === 'ready'", 20 * 60_000);
		await t.p.click("#setup button.main");
		x.eq(await t.must("dpkg-query -W -f '${db:Status-Abbrev}' bunix-desktop"), "ii", "desktop installed again");
		x.eq(await t.p.evaluate("document.getElementById('m-desktop').checkVisibility()"), true, "desktop button in the same visit");
	}
}

/** Moments of the installation, by what Linux says at them. */
const MOMENTS: [string, string][] = [
	["the download", "/^Get:3/m"], ["the unpacking", "/Unpacking icewm/"], ["our package, unpacked", "/Unpacking bunix-desktop|Preparing to unpack .*package\\.deb/"], ["the settings", "/Setting up libgtk/"], ["our package, set up", "/Setting up bunix-desktop/"],
];
/** apt unpacks all before it sets up one, and Continue finishes what is unpacked. So a moment after that has its own Linux. */
const EARLY = MOMENTS.slice(0, 3), SETTINGS = [MOMENTS[3]!], END = [MOMENTS[4]!];

const MANUAL_APT = "apt-get install -y -q --no-install-recommends sl && apt-get remove -y -q sl";

/** An interrupted dpkg journal belongs to the user until Continue. */
async function beforeContinue(x: Bench, t: Tab): Promise<void> {
	const journal = "set -- /var/lib/dpkg/updates/[0-9]*; if test -f \"$1\"; then sha256sum /var/lib/dpkg/status \"$@\"; fi";
	const before = await t.must(journal);
	if (before) {
		// apt must still see the interruption. Setup must not repair it in the background.
		const apt = await t.sh("LC_ALL=C apt-get install -y -q --no-install-recommends sl 2>&1", "root", 300_000);
		x.eq(apt.exitCode, 100, "apt reports the interrupted journal");
		x.match(apt.stdout, /dpkg was interrupted/);
		x.eq(await t.must(journal), before, "unchanged dpkg state before Continue");
		x.note("apt needs the interrupted journal repaired");
	} else {
		await t.must(MANUAL_APT, "root", 300_000);
		x.note("apt works before Continue");
	}
	await t.p.click("#notice-buttons button:text-is('Continue')");
}

const cuts = (moments: [string, string][]) => async (x: Bench): Promise<void> => {
	let t = await textOnly(x);
	const good = await t.must(WELL);
	await begin(x, t, ["desktop"]);
	for (const [name, re] of moments) {
		for (const end = Date.now() + 15 * 60_000; ; await sleep(20)) {
			const [is, there] = await t.p.evaluate(`[document.getElementById("setup").dataset.page, ${re}.test(document.querySelector("#setup-say pre")?.textContent ?? "")]`) as [string, boolean];
			if (there) break;
			if (is === "ready" || Date.now() > end) throw new Error(`${name} did not come: ${is}: ${(await t.p.evaluate(`document.querySelector("#setup-say pre")?.textContent.slice(-3000)`)) as string}`);
		}
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await open(x, "kill");
		await t.mayStartAnew("the browser died in an installation");
		await t.waitRunning();
		// The terminal is there, and the files, whatever state the packages are in.
		x.eq(await t.must("cat /home/user/file; sha256sum </home/user/big"), good.split("\n").slice(0, 2).join("\n"), `the files after a kill in: ${name}`);
		// Wait for the question before checking the package state.
		await until(t, "the notice about the cut change", "!document.getElementById('notice').hidden && /still changing your programs/.test(document.getElementById('notice').innerText)", 180_000);
		x.note(`killed in ${name}: ${(await t.must("dpkg --audit | grep -c '^ ' || true")).trim()} packages not finished then`);
		await beforeContinue(x, t);
	}
	await finish(x, t);
	await t.must(MANUAL_APT, "root", 300_000);
	x.eq(await t.must(WELL), good, "Linux is well");
};

/** The other ways in which an installation is cut. After each one the terminal is there, the files are whole, and "Continue" or "Try again" goes on. */
type How = "tab" | "line" | "full";
const FILL = "/home/user/filler";
const fill = (leave: number) => `fallocate -l $(($(df -Pk / | awk 'NR == 2 { print $4 }') - ${leave}))KiB ${FILL}`;

async function broken(x: Bench, how: How): Promise<void> {
	let t = await textOnly(x);
	const good = await t.must(WELL), whole = good.split("\n").slice(0, 2).join("\n"), files = () => t.must("cat /home/user/file; sha256sum </home/user/big");
	if (how === "full") await t.must(fill(150 * 1024));
	await begin(x, t, ["desktop"]);
	const moments = how === "tab" ? EARLY : [MOMENTS[0]!];
	for (const [name, re] of moments) {
		if (how !== "full") for (const end = Date.now() + 15 * 60_000; ; await sleep(20)) {
			const [is, there] = await t.p.evaluate(`[document.getElementById("setup").dataset.page, ${re}.test(document.querySelector("#setup-say pre")?.textContent ?? "")]`) as [string, boolean];
			if (there) break;
			if (is === "ready" || Date.now() > end) throw new Error(`${name} did not come: ${is}`);
		}
		if (how === "tab") {
			const gone = t.p as unknown as { close(): Promise<void> };
			const other = await x.tab();
			await gone.close();
			await (other.p as unknown as { close(): Promise<void> }).close().catch(() => {});
			t = await open(x);
			await t.mayStartAnew("the tab was closed in an installation");
			await t.waitRunning();
			x.eq(await files(), whole, `the files after a closed tab in: ${name}`);
			await until(t, "the notice about the cut change", "!document.getElementById('notice').hidden && /still changing your programs/.test(document.getElementById('notice').innerText)", 180_000);
			await beforeContinue(x, t);
			x.note(`closed the tab in ${name}: files whole`);
			continue;
		}
		// The line or the room goes while Linux runs, and comes back when the page has said so.
		if (how === "line") await t.must("ip route show default >/tmp/route; ip link set eth0 down");
		// A lost line is waited for without a question; a full drive needs the user.
		await until(t, "the page says that it stopped", how === "line" ? "!!document.querySelector('#setup .trouble:not([hidden])')" : "[...document.querySelectorAll('#setup .trouble:not([hidden]) button')].some((b) => b.textContent === 'Try again')", 20 * 60_000);
		const said = await text(t);
		x.note(`${how}: the page says: ${said.replace(/\s+/g, " ").slice(0, 300)}`);
		await (t.p as unknown as { screenshot(o: object): Promise<unknown> }).screenshot({ path: `${process.env.PICTURES ?? x.dir}/cut-${how}.png` });
		x.eq(await files(), whole, `the files while it is stopped`);
		if (how === "full") x.match(said, /Linux ran out of space/);
		await t.must(how === "line" ? "ip link set eth0 up; ip route replace $(head -n 1 /tmp/route)" : `rm ${FILL}`);
		if (how === "full") await t.p.click("#setup .trouble:not([hidden]) button:text-is('Try again')");
	}
	await finish(x, t);
	if (how === "tab") await t.must(MANUAL_APT, "root", 300_000);
	x.eq(await t.must(WELL), good, "Linux is well");
}

/** Lines of a pen that was not there before. Each press that X gets is one of them. */
async function strokes(x: Bench, t: Tab): Promise<number> {
	await t.must("export DISPLAY=:0; : >/tmp/pen; setsid xinput test-xi2 --root >/tmp/pen 2>&1 </dev/null & sleep 1; test -s /tmp/pen || sleep 2", "user");
	const at = await t.p.evaluate(`(({ x, y, width, height }) => [x + width * 0.55, y + height * 0.35])(${SCREEN}.getBoundingClientRect())`) as [number, number];
	const p = t.p as unknown as { context(): { newCDPSession(p: object): Promise<{ send(m: string, o: object): Promise<void> }> } };
	const cdp = await p.context().newCDPSession(t.p as unknown as object);
	for (let i = 0; i < 32; i++) {
		const send = (type: string, dx: number, force: number) => cdp.send("Input.dispatchMouseEvent", { type, x: at[0] + dx, y: at[1] + i * 2, force, buttons: force ? 1 : 0, button: "left", pointerType: "pen", clickCount: 1 });
		await send("mousePressed", 0, 0.4);
		await send("mouseMoved", 12, 0.6);
		await send("mouseReleased", 24, 0);
		await sleep(250);
	}
	await sleep(2000);
	const got = await t.must("pkill -x xinput; awk '/RawButtonPress/ { getline; if ($2 == 2) n++ } END { print n + 0 }' /tmp/pen", "user");
	return Number(got);
}

/** A Linux with the desktop in a layer, set up on the old site with choices of its own, and then the page under test. */
async function updated(x: Bench, cut: boolean): Promise<void> {
	const was = process.env.OLD_SITE, now = process.env.OUT!;
	if (!was) throw new Error("OLD_SITE: the files of the version before");
	const from = deployed(`${x.dir}-old`, was, was), to = deployed(`${x.dir}-new`, now, now, was), show = new Switch(x, from);
	const picture = async (t: Tab, name: string) => void await (t.p as unknown as { screenshot(o: object): Promise<unknown> }).screenshot({ path: `${process.env.PICTURES ?? x.dir}/${name}.png` });
	const desktop = async (t: Tab) => {
		await t.p.click("#m-desktop");
		await opened(t);
		await sleep(5000);
		await t.p.keyboard.press("Escape");
	};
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
		await t.must("mkdir -p /home/user/.config/bunix; printf 'dark 1\\n' >/home/user/.config/bunix/look.conf; echo mine >/home/user/file; chown -R user: /home/user; echo '# mine' >>/etc/X11/icewm/preferences; sync");
		const look = await t.must("cat /home/user/.config/bunix/look.conf");
		await until(t, "a save", "bunix.session.machine.stats?.saved", 60_000);
		await t.parked();
		await leave(x, t);
		await show.to(to);
		t = await newPage(x, to);
		await until(t, "the offer of a newer desktop", "!document.getElementById('notice').hidden && /A newer desktop is ready/.test(document.getElementById('notice').innerText)", 180_000);
		await picture(t, "update-notice");
		x.note(`offered: ${await t.p.evaluate("document.getElementById('notice-text').textContent")}`);
		if (!cut) {
			await desktop(t);
			x.note(`pen before the update: ${await strokes(x, t)} of 32 lines`);
			await t.p.click("#m-terminal").catch(() => {});
		}
		const begun = async () => {
			await programs(t);
			type Page = { emulateMedia(o: object): Promise<void>; setViewportSize(s: object): Promise<void>; viewportSize(): { width: number; height: number } | null };
			const p = t.p as unknown as Page, size = p.viewportSize();
			for (const [theme, width, height, name] of [["dark", 1280, 720, "laptop-dark"], ["light", 390, 740, "phone-light"], ["dark", 390, 740, "phone-dark"], ["light", 1280, 720, "laptop-light"]] as const) {
				await p.emulateMedia({ colorScheme: theme });
				await p.setViewportSize({ width, height });
				await sleep(500);
				await picture(t, `update-offer-${name}`);
			}
			if (size) await p.setViewportSize(size);
			await t.p.click("#desktop-update");
			x.match(await text(t), /Updates the desktop\. That downloads about [\d.]+ [MK]B and needs about \d+ MB on the drive\. Linux restarts once to use it\./);
			await picture(t, "update-before-the-click");
			await t.p.click("#setup button.main");
		};
		const t0 = Date.now();
		await begun();
		if (cut) {
			for (const end = Date.now() + 10 * 60_000; !await t.p.evaluate(`/Unpacking bunix-desktop|Preparing to unpack package.deb/.test(document.querySelector("#setup-say pre")?.textContent ?? "")`); await sleep(20)) if (Date.now() > end) throw new Error("the unpacking did not come");
			x.b.kill("browser");
			await x.b.gone();
			await x.browser();
			t = await open(x, "kill");
			await t.mayStartAnew("the browser died in an update");
			await t.waitRunning();
			await until(t, "the notice about the cut change", "!document.getElementById('notice').hidden && /still changing your programs/.test(document.getElementById('notice').innerText)", 180_000);
			x.eq(await t.must("dpkg --audit; test -x /usr/lib/podos/web-desktop && cat /home/user/file"), "mine", "whole again before Continue");
			await t.p.click("#notice-buttons button:text-is('Continue')");
		}
		await until(t, "the end of the update", "document.getElementById('setup').dataset.page === 'ready'", 20 * 60_000);
		x.match(await text(t), /The desktop is updated\./);
		await picture(t, "update-done");
		const boot = await t.must("cat /proc/sys/kernel/random/boot_id");
		await t.p.click("#setup button.main");
		await until(t, "Linux after its restart", "bunix.session.state === 'running' && !!bunix.session.machine", 180_000);
		for (const end = Date.now() + 180_000; (await t.sh("cat /proc/sys/kernel/random/boot_id").then((r) => r.stdout.trim(), () => boot)) === boot; await sleep(500)) if (Date.now() > end) throw new Error("Linux did not start again");
		await opened(t);
		await t.mayStartAnew("the desktop was updated");
		x.note(`update: ${((Date.now() - t0) / 1000).toFixed(0)} s from the click to the new desktop`);
		await picture(t, "update-desktop");
		x.match(await t.must("dpkg-query -W -f '${db:Status-Abbrev} ${Version}' bunix-desktop"), /^ii +\d+\+[0-9a-f]{12}$/);
		x.eq(await t.must("dpkg --audit; cat /home/user/file"), "mine", "the file of the user");
		x.eq(await t.must("cat /home/user/.config/bunix/look.conf"), look, "the look of the user");
		x.note(`kept: ${(await t.must("cd /var/lib/bunix/replaced && find . -type f -printf '%s %p; ' && tail -n 1 etc/X11/icewm/preferences*")).replace(/\n/g, " | ")}`);
		x.match(await t.must("cat /var/lib/bunix/replaced/etc/X11/icewm/preferences*"), /# mine$/m, "what the user had changed in /etc");
		x.eq(await t.must("cd /tmp; (aplay -q /usr/share/sounds/alsa/Front_Center.wav; echo $? >one) & sleep 0.3; aplay -q /usr/share/sounds/alsa/Front_Center.wav; echo $? >two; wait; cat one two", "user", 120_000), "0\n0", "two programs with sound");
		const lines = await strokes(x, t);
		x.note(`pen after the update: ${lines} of 32 lines`);
		x.eq(lines, 32, "no line of the pen is lost");
		await programs(t);
		if (!await t.p.evaluate("!!document.getElementById('feature-screen-reader')")) await t.p.click("#features-all");
		x.eq(await t.p.evaluate("!!document.getElementById('feature-screen-reader') && !document.getElementById('desktop-update')"), true, "the screen reader is offered, and no update any more");
		await picture(t, "update-programs-after");
	} finally {
		show.end();
		for (const d of [from, to]) rmSync(d, { recursive: true, force: true });
	}
}

async function old(x: Bench, rollback = false): Promise<void> {
	const was = process.env.OLD_SITE, now = process.env.OUT!;
	if (!was) throw new Error("OLD_SITE: the files of the version before");
	const back = `${x.dir}-back`;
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
		if (rollback) {
			const good = await t.must(WELL);
			await t.parked();
			await leave(x, t);
			await show.to(deployed(back, was, was, now));
			t = await newPage(x, back);
			await programs(t);
			await t.p.click("#setup button.main");
			x.eq(await t.p.evaluate("bunix.session.record.features.includes('desktop')"), false, "r10 removed the desktop from the record");
			await t.parked();
			await leave(x, t);
			await show.to(to);
			t = await newPage(x, to);
			await until(t, "the desktop button after r10", "document.getElementById('m-desktop').checkVisibility()", 30_000);
			x.eq(await t.p.evaluate("bunix.session.record.features.includes('desktop')"), true, "the record follows Linux");
			x.eq(await t.must(WELL), good, "Linux and the user files after both versions");
		}
	} finally {
		show.end();
		for (const d of [from, to, back]) rmSync(d, { recursive: true, force: true });
	}
}

if (process.argv[1]?.endsWith("desktop-later.ts")) await main({ light: { run: looks("light") }, dark: { run: looks("dark") }, remove: { run: remove }, readd: { run: (x) => remove(x, true) }, rollback: { run: (x) => old(x, true) }, cuts: { run: cuts(EARLY) }, "cuts-settings": { run: cuts(SETTINGS) }, "cuts-end": { run: cuts(END) }, old: { run: old }, tab: { run: (x) => broken(x, "tab") }, line: { run: (x) => broken(x, "line") }, full: { run: (x) => broken(x, "full") }, update: { run: (x) => updated(x, false) }, "update-cut": { run: (x) => updated(x, true) } });

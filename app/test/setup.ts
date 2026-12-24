// SPDX-License-Identifier: 0BSD
// Setup as a person who has never seen Linux does it: only the main button of
// each page is pressed.   node test/setup.ts [CASE...]
//
//   quick     the recommended setup, from the first page to a Linux that works, and the next visit
//   systems   each system of the build through all pages (SYSTEMS_ONLY="ubuntu alpine": these only), and its next visit
//   dark      the first look of the desktop is that of the page: dark, then light
//   choose    each page with its main button, and one small feature beside what is recommended
//   python    a Linux with text only, and a larger feature
//   kill      the browser is killed in each state, and the next visit goes on; kill-STATE: in this one only
//   line      the site and the internet go away in the middle of the download
//   late      the line goes away while Linux starts, and while it installs a program
//   early     a slow line: Linux is ready before all of it is here, and later it starts without internet
//   away      the long download on a slow line: the progress goes on, and a closed or killed tab goes on where it was
//   light     "text only" on the first page: its size beside the button, and a Linux without a desktop
//   hole      two pieces of the image do not come: setup waits for the one that it needs, and nobody is asked; without the other one
//             Linux is ready, and the page does not promise a start without internet until it is there
//   room      the drive gets full while the rest comes: the page says that it is the drive
//   pair      a second Linux with the same image, while the first one still loads
//   full      the browser has no more room, then it has
//   tabs      a double click, two tabs that install, and a tab that comes late
//   stop      the user deletes a setup, and one that has ended is not deleted
//   programs  a Linux that is ready gets one more program and loses another one, also with a kill in the middle
//   everything  each single thing, one of several and a program by its name, and the way back later
//   second    a second Linux beside the first, the start page, and the deletion of one
//   file      review, install and export a recipe with a package and shell commands
//   file-kill the browser is killed in a shell command after its predecessor was recorded
//   file-race two first-visit tabs approve different recipes
//   check-time measure the package audit, dependency check and guest operation in Debian
//   login     the console gets a new login at each moment of the one before
//   login-slow  the same with an old shell that needs 8 s for its end
//   pictures  a real setup, with a picture of each page and state in PICTURES (a directory), light and dark
//   visits    check every file append and resume, and report time from the address to Linux
//   visits-ack close immediately after each guest acknowledgement and read the whole file on reopening

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { NEW_LOGIN } from "../src/new-login.ts";
import { choices } from "./setup-choices.ts";
import { fourSystems } from "./setup-four.ts";
import { file, fileRace } from "./setup-files.ts";
import { LINE, rest } from "./setup-rest.ts";
import { choose, CUTS, leave, loaded, open, own, page, picture, press, reach, ready, step, text, until, usual, works } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";

/** Each system that the wizard offers, one after the other in one browser, so that the later ones stand beside the earlier. */
async function systems(x: Bench): Promise<void> {
	const all = x.s.release.systems, ids = (process.env.SYSTEMS_ONLY ?? Object.keys(all).join(" ")).split(" ");
	let first = true;
	for (const id of ids) {
		const { title, version } = all[id]!;
		let t = await x.tab();
		if (!first) await t.p.goto(`${x.s.url}?new`);
		first = false;
		await until(t, "the first page", "document.getElementById('setup').dataset.page === 'welcome'", 60_000);
		await t.p.click("#setup-own");
		if (id === ids[0]) await picture(t, "systems");
		if (Object.keys(all).length > 1) await t.p.click(`#system-${id}`);
		for (let p = ""; (p = await page(t)) !== "progress";) {
			await t.p.click("#setup button.main");
			await until(t, `a page after ${p}`, `document.getElementById('setup').dataset.page !== ${JSON.stringify(p)}`, 10_000);
		}
		await ready(x, t);
		const kind = await t.p.evaluate("bunix.record.features?.includes('desktop')") ? "desktop" : "terminal";
		x.ok((await text(t)).includes(`bunix-${id}-${version}-${kind}`), `the full name of ${id}`);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		const machine = await t.p.evaluate("bunix.record.id") as string;
		x.eq(await t.must(". /etc/os-release; echo $ID"), id === "arch" ? "archarm" : id, "the system");
		await t.must(`echo ${id} >/home/user/mine; sync`);
		await leave(x, t);
		await x.browser();
		t = await x.tab();
		await t.p.goto(`${x.s.url}?m=${machine}`);
		const t0 = Date.now();
		await t.waitRunning();
		x.note(`${title}: the next visit ${Date.now() - t0} ms`);
		x.eq(await t.must("cat /home/user/mine"), id, "the file of the user");
		await leave(x, t);
		await x.browser();
	}
	const t = await x.tab();
	if (ids.length > 1) {
		await t.waitView("home");
		x.eq(await t.p.evaluate("document.querySelectorAll('#home h2').length"), ids.length, "machines on the start page");
		await picture(t, "home");
	}
}

/** VISITS_KILL=1: the browser goes away with no word to the page, as after a crash. */
async function visits(x: Bench): Promise<void> {
	let t = await open(x);
	await press(x, t, ["welcome"]);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	const all = Number(process.env.VISITS ?? 20), ms: number[] = [], bad: string[] = [], questions: number[] = [];
	for (let i = 0; i < all; i++) {
		await t.waitText(/user@bunix:~\$ ?$/);
		if (i % 2) await t.type(`echo ${i} >>visits`);
		if (process.env.VISITS_KILL) await until(t, "a save", "bunix.session.machine.stats?.saved", 60_000);
		// A user who typed sees the answer before the window closes.
		else if (i % 2) await t.waitText(new RegExp(`echo ${i} >>visits\\n(?:.*\\n)*user@bunix:~\\$ ?$`));
		const was = await t.p.evaluate("bunix.session.machine.state + ', saved ' + bunix.session.machine.stats?.saved + '; ' + bunix.log.slice(-3).join(' | ')");
		const asked = x.b.asked;
		await (process.env.VISITS_KILL ? x.b.close() : leave(x, t));
		if (x.b.asked > asked) questions.push(i + 1);
		await x.browser();
		const t0 = Date.now();
		t = await open(x);
		// This case counts them all and is red at its end.
		const r = await t.mayStartAnew("all visits are counted first");
		ms.push(Date.now() - t0);
		if (r.how !== "resumed") bad.push(`visit ${i + 1}: ${r.why?.code} ${r.why?.detail}; before the end: ${was}`);
	}
	const by = [...ms].sort((a, b) => a - b);
	x.note(`${all} later visits: ${all - bad.length} from the saved memory; ${by[0]} to ${by.at(-1)} ms, median ${by[by.length >> 1]} ms, ${ms.filter((n) => n > 2000).length} over 2 s`);
	x.note(`visit times in order (ms): ${ms.join(", ")}`);
	x.note(`the browser asked before ${questions.length ? `visit ${questions.join(", ")}` : "none"}`);
	for (const b of bad) x.note(b);
	x.eq(await t.must("cat /home/user/visits"), Array.from({ length: all >> 1 }, (_, i) => String(2 * i + 1)).join("\n"), "what the user wrote in the visits");
	x.eq(bad, [], "visits that started from the disk");
}

async function visitsAck(x: Bench): Promise<void> {
	let t = await open(x);
	await press(x, t, ["welcome"]);
	await t.p.click("#setup-next");
	await t.waitRunning();
	const id = await t.p.evaluate("bunix.session.record.id"), all = Number(process.env.ACK_VISITS ?? 6), lines: string[] = [];
	x.ok(Number.isSafeInteger(all) && all > 0, "ACK_VISITS is a positive integer");
	for (let i = 1; i <= all; i++) {
		await until(t, "a parked machine before typing", "bunix.session.machine.state === 'parked'", 90_000);
		const seq = String(i).padStart(3, "0");
		lines.push(seq);
		await t.type(`printf '%s\\n' '${seq}' >> ~/ack-visits && printf 'written-%s\\n' '${seq}'`);
		// Only guest output has this complete line. Close before polling for any save.
		await t.waitText(new RegExp(`(?:^|\\n)written-${seq}(?:\\n|$)`));
		await Promise.all([t.p.waitForEvent("close", { timeout: 30_000 }), t.p.close({ runBeforeUnload: true })]);
		await x.b.close();
		await x.browser();
		const at = Date.now();
		t = await open(x);
		const report = await t.waitRunning();
		x.note(`acknowledged ${seq}: ${report.how} in ${Date.now() - at} ms`);
		x.eq(await t.p.evaluate("bunix.session.record.id"), id, "the same Linux");
		const r = await t.exec("/bin/cat", ["/home/user/ack-visits"], "user");
		x.eq(r.exitCode, 0, `read after acknowledgement ${seq}`);
		x.eq(r.stdout, lines.join("\n") + "\n", `all acknowledged writes through ${seq}`);
	}
}

/** Pictures of a real setup: nothing in them is made up. The size is that of a usual laptop. */
async function pictures(x: Bench): Promise<void> {
	const dir = process.env.PICTURES ?? join(x.dir, "..", "pictures"), t = await open(x), view = { width: 1366, height: 768 };
	mkdirSync(dir, { recursive: true });
	await t.p.setViewportSize(view);
	const page_ = t.p as typeof t.p & { emulateMedia(o: object): Promise<void> }, taken = new Set<string>();
	let n = 0;
	const shot = async (name: string) => {
		if (taken.has(name)) return;
		taken.add(name);
		n++;
		for (const colorScheme of ["light", "dark"]) {
			await page_.emulateMedia({ colorScheme });
			await sleep(400);
			await t.p.screenshot({ path: join(dir, `real-${String(n).padStart(2, "0")}-${name}-${colorScheme}.png`) });
		}
	};
	await sleep(3000);
	await shot("welcome");
	await t.p.click("#setup-own");
	for (const p of ["system", "use", "features", "pc", "summary"]) {
		if (await page(t) !== p) continue;
		if (p === "features") await t.p.click("#feature-tools");
		await sleep(300);
		await shot(p);
		await t.p.click("#setup button.main");
	}
	for (const end = Date.now() + 10 * 60_000; await page(t) !== "ready" && Date.now() < end; await sleep(150)) {
		const s = await step(t), words = await t.p.evaluate("document.querySelector('#setup-say pre')?.textContent ?? ''") as string;
		if (s === "loading" && await t.p.evaluate("document.getElementById('setup-bar').value > 80")) await shot("loading");
		if (s === "features" && /Unpacking/.test(words)) {
			await t.p.evaluate("document.getElementById('setup-say').open = true");
			await shot("installing");
			await t.p.evaluate("document.getElementById('setup-say').open = false");
		}
		if (s === "checking") await shot("checking");
	}
	await shot("ready");
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.waitText(/user@bunix:~\$ ?$/);
	await t.type("date; cat /etc/os-release | head -2; mc --version | head -1");
	await t.waitText(/Midnight Commander/);
	await sleep(500);
	await shot("linux");
	x.note(`${n * 2} pictures: ${[...taken].join(", ")}`);
}

/** The browser is killed in each of these states, and the next visit goes on with the same machine. */
async function kill(x: Bench, cuts: typeof CUTS): Promise<void> {
	// An image without programs to choose, or without settings, has no such state, and with no program nothing is checked.
	const { features, agent } = x.s.main, tools = !!features?.tools, there = cuts.filter(([state]) => ["features", "checking"].includes(state) ? tools : state !== "settings" || "settings" in agent.limits);
	let t = await open(x);
	await own(t, tools ? "features" : "pc");
	if (tools) await t.p.click("#feature-tools");
	for (const p of [...(tools ? ["features"] : []), "pc", "summary"]) {
		x.eq(await page(t), p, "the page");
		await t.p.click("#setup button.main");
	}
	const id = await (async () => { await until(t, "the record", "bunix.record?.id", 10_000); return t.p.evaluate("bunix.record.id"); })();
	for (const [state, when] of there) {
		await reach(x, t, state, when);
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await open(x, "kill");
		x.eq(await t.p.evaluate("bunix.record?.id"), id, `after the kill in ${state}: the same machine`);
		// The last write can come before the browser is dead. Then the next visit opens the Linux that is ready.
		if (state === "reopening" && await t.view() === "machine") {
			await t.waitRunning();
			x.eq(await t.p.evaluate("[bunix.record.state, bunix.record.setup ?? null]"), ["ready", null], "a finished Linux");
			x.note("killed in reopening: it was ready already");
			return;
		}
		x.eq(await page(t), "progress", `after the kill in ${state}: setup goes on by itself`);
		x.match(await text(t), /files that Linux needs to start[^]*other system files download while you use Linux/, "what is here, and what comes later");
		x.note(`killed in ${state}: goes on at ${await step(t)}`);
	}
	await ready(x, t);
	x.eq(await t.p.evaluate("bunix.machines.list().then((l) => l.length)"), 1, "setups");
	await works(x, t, [...await usual(x, t), ...tools ? ["tools"] : []]);
}

async function programs(x: Bench): Promise<void> {
	let t = await open(x);
	await press(x, t, ["welcome"]);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo mine >/home/user/file; sync");
	const first = await t.p.evaluate("bunix.record.features ?? []");
	const choose_ = async (id: string) => {
		await t.p.click("#m-more");
		await t.p.click("[data-do=programs]");
		await t.p.click(`#feature-${id}`);
		await t.p.click("#setup button.main");
	}, done = () => until(t, "the end of the change", "document.getElementById('setup').dataset.page === 'ready'", 10 * 60_000), has = () => t.p.evaluate("[bunix.record.features, bunix.session.record.features, bunix.session.record.change ?? null]");
	await choose_("tools");
	await until(t, "the installation", "/Unpacking/.test(document.querySelector('#setup-say pre').textContent)", 10 * 60_000);
	x.b.kill("browser");
	await x.b.gone();
	await x.browser();
	t = await open(x, "kill");
	await t.mayStartAnew("the browser died while a program was installed");
	await until(t, "the notice about the cut change", "!document.getElementById('notice').hidden", 30_000);
	await t.p.click("#notice-buttons button");
	await done();
	await t.p.click("#setup button.main");
	x.match(await t.must("TERM=xterm mc --version | head -1; cat /home/user/file"), /Midnight Commander[^]*mine/, "the program and the file");
	x.note(`after a kill in the installation: ${JSON.stringify(await has())}`);
	// A program of the user that needs one of them: nothing goes, and the page says why.
	await t.must("cd /tmp && mkdir -p own/DEBIAN && printf 'Package: my-tool\\nVersion: 1\\nArchitecture: all\\nMaintainer: x <x@x>\\nDepends: mc\\nDescription: x\\n' >own/DEBIAN/control && dpkg-deb -b own own.deb >/dev/null && sudo dpkg -i own.deb >/dev/null && echo there");
	await choose_("tools");
	await until(t, "the question", "document.querySelector('.trouble:not([hidden]) button')", 120_000).catch((e: Error) => { if (!/a problem before/.test(e.message)) throw e; });
	x.match(await t.p.evaluate("document.querySelector('.trouble:not([hidden])').innerText"), /You installed my-tool yourself, and it needs/);
	await t.p.evaluate("document.querySelectorAll('.trouble:not([hidden]) button')[1].click()");
	await done();
	await t.p.click("#setup button.main");
	x.eq(await t.must("command -v mc; sudo dpkg -r my-tool >/dev/null && echo gone"), "/usr/bin/mc\ngone", "both are still there");
	await choose_("tools");
	await done();
	await t.p.click("#setup button.main");
	x.eq(await t.must("command -v mc || echo gone; cat /home/user/file"), "gone\nmine", "after the removal");
	x.eq((await has() as unknown[])[1], first, "features after the removal");
}

async function second(x: Bench): Promise<void> {
	let t = await open(x);
	await press(x, t, ["welcome"]);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo first >/home/user/file; sync");
	await t.p.click("#m-more");
	await t.p.click("[data-do=home]");
	await t.waitView("home");
	await t.p.click("#home-new");
	await until(t, "the first page of setup", "document.getElementById('setup').dataset.page === 'welcome'", 60_000);
	await ready(x, (await t.p.click("#setup button.main"), t));
	await t.p.click("#setup button.main");
	await t.waitRunning();
	x.eq(await t.must("ls /home/user/file 2>/dev/null || echo none"), "none", "the second one has its own files");
	await x.b.close();
	await x.browser();
	t = await x.tab();
	await t.waitView("home");
	x.eq(await t.p.evaluate("document.querySelectorAll('#home h2').length"), 2, "machines on the start page");
	await t.p.click("#home .machines button");
	await t.waitRunning();
	x.eq(await t.must("cat /home/user/file"), "first", "the file of the first one");
	await t.p.goto(`${x.s.url}?home`);
	await t.waitView("home");
	await t.p.click("#home .machines li button:last-child");
	await t.p.click("#ask-yes");
	await until(t, "one machine", "document.querySelectorAll('#home h2').length === 1", 60_000);
	await t.p.goto(x.s.url);
	await t.waitRunning();
	x.eq(await t.must("cat /home/user/file"), "first", "one machine opens with no question");
}

/** The console gets a new login at each moment of the one before. There is always one greeting, and one prompt with the name of now. */
async function login(x: Bench): Promise<void> {
	const t = await x.first(), root = (sh: string) => t.exec("/bin/sh", ["-c", sh], "root", 60_000);
	await t.waitRunning();
	await t.waitText(/user@\S+:~\$ ?$/);
	for (const [n, ms] of [0, 20, 50, 100, 200, 300, 450, 600, 800, 1100, 1500].entries()) {
		// systemd counts the starts of a unit that come one after the other.
		await root(`systemctl reset-failed; ${NEW_LOGIN}`);
		await sleep(ms);
		await root(`printf 'pc${n}' >/proc/sys/kernel/hostname; ${NEW_LOGIN}`);
		const seen = await t.waitText(new RegExp(`user@pc${n}:~\\$ ?$`));
		x.eq([(seen.match(/Welcome to your Linux/g) ?? []).length, (seen.match(/user@/g) ?? []).length], [1, 1], `a second login after ${ms} ms: ${seen}`);
	}
	x.eq(await t.must("systemctl is-system-running || systemctl --failed --no-legend --plain"), "running", "systemd");
}

/** An old shell that needs long for its end, as when a piece of its files is still on its way. What the user types after the new login stays. */
async function slowLogin(x: Bench): Promise<void> {
	const t = await x.first();
	await t.waitRunning();
	await t.waitText(/user@\S+:~\$ ?$/);
	await t.type("trap 'sleep 8; exit' HUP");
	await sleep(500);
	const t0 = Date.now(), { exitCode } = await t.exec("/bin/sh", ["-c", NEW_LOGIN], "root", 90_000);
	x.note(`the new login is there after ${Date.now() - t0} ms`);
	x.eq(exitCode, 0, "the script");
	await t.type("P=typed");
	await sleep(12_000);
	await t.type("echo it-$P-");
	const seen = await t.waitText(/\nit-.*-\n/);
	x.match(seen, /\nit-typed-\n/, "what was typed after the new login");
	x.eq((seen.match(/Welcome to your Linux/g) ?? []).length, 1, "greetings");
}

const LOOK = "/home/user/.config/bunix/look.conf";
/** The desktop opens as the page has shown it: dark on a dark page, and with no word about it on a light one. */
async function dark(x: Bench): Promise<void> {
	const dir = x.dir;
	for (const colorScheme of ["dark", "light"]) {
		(x as { dir: string }).dir = `${dir}-${colorScheme}`;
		await x.b.close();
		await x.browser();
		const t = await open(x);
		await (t.p as unknown as { emulateMedia(o: object): Promise<void> }).emulateMedia({ colorScheme });
		await press(x, t, ["welcome"]);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		x.eq(await t.must(`grep ^dark ${LOOK}; stat -c %U ${LOOK} 2>/dev/null; true`), colorScheme === "dark" ? "dark 1\nuser" : "", colorScheme);
		// The bar reads that at its start, and sets the windows and the programs to it.
		await t.p.click("#m-desktop");
		const theme = () => t.must("sed -n 's/^gtk-theme-name=//p' /home/user/.config/gtk-3.0/settings.ini 2>/dev/null; true");
		for (const end = Date.now() + 90_000; !await theme(); await sleep(500)) x.ok(Date.now() < end, "the desktop started");
		x.eq(await theme(), `bunix-${colorScheme}`, "the look of the desktop");
		await sleep(5000);
		if (process.env.PICTURES) await t.p.screenshot({ path: join(process.env.PICTURES, `desktop-${colorScheme}.png`) });
	}
	(x as { dir: string }).dir = dir;
}

async function checkTime(x: Bench): Promise<void> {
	const t = await x.first(), p = x.s.main;
	await t.waitRunning();
	await t.p.evaluate("bunix.session.machine.ready.then(() => true)");
	const measure = async (file: string, args: string[]) => {
		const start = performance.now(), ran = await t.exec(file, args, "root", 180_000);
		x.eq(ran.exitCode, 0, `${file} ${args.join(" ")}: ${ran.stderr}`);
		x.note(`${Math.round(performance.now() - start)} ms  ${file} ${args.join(" ")}`);
	};
	await measure("/usr/bin/dpkg", ["--audit"]);
	await measure("/usr/bin/apt-get", ["check"]);
	await measure("/usr/bin/apt-get", ["check"]);
	await measure(p.agent.path, ["--limit", String(p.agent.limits.check), "check"]);
}

await main({
	file: { run: (x) => file(x) },
	"file-kill": { run: (x) => file(x, true) },
	"file-race": { run: fileRace },
	"check-time": { run: checkTime },
	login: { run: login },
	"login-slow": { run: slowLogin },
	programs: { run: programs },
	...choices,
	four: { run: fourSystems },
	second: { run: second },
	systems: { run: systems },
	pictures: { run: pictures },
	visits: { run: visits },
	"visits-ack": { run: visitsAck },
	quick: { async run(x) {
		const t = await open(x);
		await press(x, t, ["welcome"]);
		await works(x, t, await usual(x, t));
	} },
	dark: { run: dark },
	light: { async run(x) {
		const t = await open(x), words = (id: string) => t.p.evaluate(`document.getElementById(${JSON.stringify(id)}).textContent`) as Promise<string>;
		const full = Number(/about (\d+) MB/.exec(await words("setup-offer"))?.[1]), less = Number(/instead: (\d+) MB/.exec(await words("setup-text"))?.[1]);
		x.ok(less > 0 && less < full, `text only is smaller: ${less} of ${full} MB`);
		await own(t, "use");
		x.match(await t.p.evaluate("document.getElementById('setup').innerText") as string, new RegExp(`Downloads ${less} MB in all\\.`), "the same size on the page of the desktop");
		await t.p.goto(x.s.url);
		await until(t, "the first page", "document.getElementById('setup').dataset.page === 'welcome'", 60_000);
		await t.p.click("#setup-text");
		await ready(x, t);
		await works(x, t, []);
	} },
	choose: { run: (x) => choose(x, "tools", "as it is") },
	python: { run: (x) => choose(x, "python", "terminal") },
	kill: { run: (x) => kill(x, CUTS) },
	...Object.fromEntries(CUTS.map((cut) => [`kill-${cut[0]}`, { run: (x: Bench) => kill(x, [cut]) }])),
	line: { options: LINE, async run(x) {
		const t = await open(x);
		await t.p.click("#setup button.main");
		await until(t, "a part of the download", "(bunix.record?.setup?.loaded.done ?? 0) > 10e6", 60_000);
		const had = await loaded(t);
		x.s.down = true;
		await x.b.ctx.setOffline(true);
		await until(t, "the words about the line", "/You're offline/.test(document.querySelector('.trouble').innerText)", 60_000);
		x.match(await text(t), /Waiting/);
		await sleep(5000);
		x.s.down = false;
		await x.b.ctx.setOffline(false);
		await ready(x, t);
		x.ok((await loaded(t)).least >= had.now, `the count went back from ${had.now}`);
		await works(x, t, await usual(x, t));
	} },
	...rest,
	full: { options: LINE, async run(x) {
		const t = await open(x), cdp = await x.b.ctx.newCDPSession(t.p), quota = (quotaSize?: number) => cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(x.s.url).origin, ...(quotaSize ? { quotaSize } : {}) });
		// Not enough at the start: setup says so before it writes anything.
		await quota(200e6);
		await t.p.click("#setup button.main");
		await until(t, "the refusal", "document.getElementById('setup-no')", 10_000);
		x.match(await text(t), /Your Linux needs about .* This browser can give the site only/);
		x.eq(await t.p.evaluate("bunix.machines.unfinished().then((l) => l.length)"), 0, "machines after the refusal");
		await quota();
		await t.p.click("#setup button.main");
		await until(t, "a part of the download", "(bunix.record?.setup?.loaded.done ?? 0) > 10e6", 60_000);
		await quota(1e6);
		await until(t, "the question", "document.querySelector('.trouble:not([hidden]) button')", 120_000).catch((e: Error) => { if (!/a problem before/.test(e.message)) throw e; });
		x.match(await text(t), /couldn't save any more Linux files/);
		await quota();
		await t.p.click(".trouble button");
		await ready(x, t);
		await works(x, t, await usual(x, t));
	} },
	tabs: { async run(x) {
		const a = await open(x), b = await open(x);
		// Both show the wizard. A double click in one, and a click in the other.
		await Promise.all([a.p.evaluate("(() => { const m = document.querySelector('#setup button.main'); m.click(); m.click(); })()"), b.p.evaluate("document.querySelector('#setup button.main').click()")]);
		await until(a, "one of the two works", "document.getElementById('setup').dataset.page === 'progress' || document.body.dataset.view === 'other'", 20_000);
		await until(b, "one of the two works", "document.getElementById('setup').dataset.page === 'progress' || document.body.dataset.view === 'other'", 20_000);
		const views = [await a.view(), await b.view()].sort();
		x.eq(views, ["other", "setup"], "one tab installs, and the other one says so");
		x.eq(await a.p.evaluate("bunix.machines.unfinished().then((l) => l.length)"), 1, "setups");
		const [works1, waits] = await a.view() === "setup" ? [a, b] : [b, a];
		x.match(await waits.p.textContent("#other"), /Setup is open in another tab/);
		await ready(x, works1);
		await works1.p.click("#setup button.main");
		await works1.waitRunning();
		await works1.must("echo mine >/home/user/file; sync");
		await works1.p.close();
		// This tab saw the setup, and it comes to the machine only after its end: its record is an old one.
		x.ok(await waits.p.evaluate("!!bunix.record.setup"), "the record of the late tab is the one of the setup");
		await waits.p.click("#take");
		await waits.waitRunning();
		x.eq(await waits.must("cat /home/user/file"), "mine", "the file of the finished machine");
		x.eq(await waits.p.evaluate("bunix.machines.list().then((l) => [l.length, l[0].setup ?? null])"), [1, null], "the machine is still ready");
	} },
	stop: { options: LINE, async run(x) {
		const t = await open(x);
		await t.p.click("#setup button.main");
		await until(t, "a part of the download", "(bunix.record?.setup?.loaded.done ?? 0) > 10e6", 60_000);
		// The question stands there until setup has ended: then the answer deletes nothing.
		await t.p.click("#setup-stop");
		await until(t, "the end of the setup", "document.getElementById('setup').dataset.page === 'ready'", 10 * 60_000);
		await t.p.click("#ask-yes");
		await sleep(1000);
		x.eq(await t.p.evaluate("bunix.machines.list().then((l) => l.length)"), 1, "machines after a late answer");
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await x.b.close();
		// Another user stops in time.
		(x as { dir: string }).dir += "-b";
		await x.browser();
		const u = await open(x);
		await u.p.click("#setup button.main");
		await until(u, "a part of the download", "(bunix.record?.setup?.loaded.done ?? 0) > 10e6", 60_000);
		await u.p.click("#setup-stop");
		await u.p.click("#ask-yes");
		await u.waitFor("document.getElementById('setup')?.dataset.page === 'welcome'", 60_000);
		x.eq(await u.p.evaluate("(async () => { const d = await (await bunix.machines.unfinished()); let n = 0; const r = await navigator.storageBuckets.open('web-disk').then((b) => b.getDirectory()); for await (const _ of (await r.getDirectoryHandle('machines-2')).keys()) n++; return [d.length, n]; })()"), [0, 0], "nothing is left of it");
	} },
});

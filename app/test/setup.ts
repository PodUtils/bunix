// SPDX-License-Identifier: 0BSD
// Setup as a person who has never seen Linux does it: only the main button of
// each page is pressed.   node test/setup.ts [CASE...]
//
//   quick     the recommended setup, from the first page to a Linux that works, and the next visit
//   systems   each system of the build through all pages (SYSTEMS_ONLY="ubuntu alpine": these only), and its next visit
//   choose    each page with its main button, and one small feature
//   python    the same with a larger one
//   kill      the browser is killed in each state, and the next visit goes on; kill-STATE: in this one only
//   line      the site and the internet go away in the middle of the download
//   late      the line goes away while Linux starts, and while it installs a program
//   early     a slow line: Linux is ready before all of it is here, and later it starts without internet
//   full      the browser has no more room, then it has
//   tabs      a double click, two tabs that install, and a tab that comes late
//   stop      the user deletes a setup, and one that has ended is not deleted
//   programs  a Linux that is ready gets one more program and loses another one, also with a kill in the middle
//   second    a second Linux beside the first, the start page, and the deletion of one
//   file      review, install and export a recipe with a package and shell commands
//   file-kill the browser is killed in a shell command after its predecessor was recorded
//   file-race two first-visit tabs approve different recipes
//   check-time measure the package audit, dependency check and guest operation in Debian
//   pictures  a real setup, with a picture of each page and state in PICTURES (a directory), light and dark
//   visits    check every file append and resume, and report time from the address to Linux
//   visits-ack close immediately after each guest acknowledgement and read the whole file on reopening

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main, type Bench } from "./case.ts";
import { choose, CUTS, leave, loaded, log, open, page, press, reach, ready, step, text, until, works } from "./setup-steps.ts";
import { sleep, type Tab } from "./site.ts";
/** A picture of the page as it is, light and dark, for a laptop and for a phone, when PICTURES names a directory. */
async function picture(t: Tab, name: string): Promise<void> {
	const dir = process.env.PICTURES, p = t.p as typeof t.p & { emulateMedia(o: object): Promise<void> };
	if (!dir) return;
	mkdirSync(dir, { recursive: true });
	for (const [size, width, height] of [["wide", 1366, 768], ["small", 390, 844]] as const) for (const colorScheme of ["light", "dark"]) {
		await p.setViewportSize({ width, height });
		await p.emulateMedia({ colorScheme });
		await sleep(400);
		await p.screenshot({ path: join(dir, `${name}-${size}-${colorScheme}.png`), fullPage: size === "small" });
	}
	await p.setViewportSize({ width: 1366, height: 768 });
	await p.emulateMedia({ colorScheme: "light" });
}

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
		x.ok((await text(t)).includes(`bunix-${id}-${version}-terminal`), `the full name of ${id}`);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		const machine = await t.p.evaluate("bunix.record.id") as string;
		x.eq(await t.must(". /etc/os-release; echo $ID"), id === "arch" ? "archarm" : id, "the system");
		await t.must(`echo ${id} >/home/user/mine; sync`);
		await leave(x, t);
		await x.browser();
		t = await x.tab();
		await t.p.goto(`${x.s.url}?m=${machine}`);
		const t0 = Date.now(), seen = await t.waitRunning();
		x.note(`${title}: the next visit ${seen.how}, ${Date.now() - t0} ms`);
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
	const all = Number(process.env.VISITS ?? 20), ms: number[] = [], bad: string[] = [];
	for (let i = 0; i < all; i++) {
		await t.waitText(/user@bunix:~\$ ?$/);
		if (i % 2) await t.type(`echo ${i} >>visits`);
		if (process.env.VISITS_KILL) await until(t, "a save", "bunix.session.machine.stats?.saved", 60_000);
		// A user who typed sees the answer before the window closes.
		else if (i % 2) await t.waitText(new RegExp(`echo ${i} >>visits\\n(?:.*\\n)*user@bunix:~\\$ ?$`));
		const was = await t.p.evaluate("bunix.session.machine.state + ', saved ' + bunix.session.machine.stats?.saved + '; ' + bunix.log.slice(-3).join(' | ')");
		await (process.env.VISITS_KILL ? x.b.close() : leave(x, t));
		await x.browser();
		const t0 = Date.now();
		t = await open(x);
		const r = await t.waitRunning();
		ms.push(Date.now() - t0);
		if (r.how !== "resumed") bad.push(`visit ${i + 1}: ${r.why?.code} ${r.why?.detail}; before the end: ${was}`);
	}
	const by = [...ms].sort((a, b) => a - b);
	x.note(`${all} later visits: ${all - bad.length} from the saved memory; ${by[0]} to ${by.at(-1)} ms, median ${by[by.length >> 1]} ms, ${ms.filter((n) => n > 2000).length} over 2 s`);
	x.note(`visit times in order (ms): ${ms.join(", ")}`);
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

/** A line on which the first download takes some seconds, so that a test can come into the middle of it: 80 Mbit/s. */
const LINE = { rate: 10e6 };

/** The browser is killed in each of these states, and the next visit goes on with the same machine. */
async function kill(x: Bench, cuts: typeof CUTS): Promise<void> {
	// An image without programs to choose, or without settings, has no such state.
	const { features, agent } = x.s.main, tools = !!features?.tools, there = cuts.filter(([state]) => state === "features" ? tools : state !== "settings" || "settings" in agent.limits);
	let t = await open(x);
	await t.p.click("#setup-own");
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
		x.note(`killed in ${state}: goes on at ${await step(t)}`);
	}
	await ready(x, t);
	x.eq(await t.p.evaluate("bunix.machines.list().then((l) => l.length)"), 1, "setups");
	await works(x, t, tools ? ["tools"] : []);
}

async function programs(x: Bench): Promise<void> {
	let t = await open(x);
	await press(x, t, ["welcome"]);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.must("echo mine >/home/user/file; sync");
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
	await t.waitRunning();
	await until(t, "the notice about the cut change", "!document.getElementById('notice').hidden", 30_000);
	await t.p.click("#notice-buttons button");
	await done();
	await t.p.click("#setup button.main");
	x.match(await t.must("TERM=xterm mc --version | head -1; cat /home/user/file"), /Midnight Commander[^]*mine/, "the program and the file");
	x.note(`after a kill in the installation: ${JSON.stringify(await has())}`);
	await choose_("tools");
	await done();
	await t.p.click("#setup button.main");
	x.eq(await t.must("command -v mc || echo gone; cat /home/user/file"), "gone\nmine", "after the removal");
	x.eq((await has() as unknown[])[1], [], "features after the removal");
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

async function pickRecipe(t: Tab, path: string): Promise<void> {
	const [picker] = await Promise.all([t.p.waitForEvent("filechooser"), t.p.click("#setup-file")]);
	await picker.setFiles(path);
	await until(t, "the file review", "document.getElementById('setup').dataset.page === 'summary'", 5000);
}

async function fileRace(x: Bench): Promise<void> {
	const a = await open(x), b = await open(x);
	const first = join(x.dir, "first.bunix.json"), other = join(x.dir, "other.bunix.json");
	writeFileSync(first, JSON.stringify({ bunix: 1, features: [], commands: ["date", "pwd"] }), "utf8");
	writeFileSync(other, JSON.stringify({ bunix: 1, features: [], commands: ["pwd", "date"] }), "utf8");
	await pickRecipe(a, first);
	await pickRecipe(b, other);
	await a.p.click("#setup-next");
	await until(a, "the first installation record", "bunix.record?.id", 30_000);
	await b.p.click("#setup-next");
	await until(b, "a conflict on the review", "document.getElementById('setup-no')", 15_000);
	x.eq([await b.view(), await page(b), await b.p.evaluate("bunix.record")], ["setup", "summary", null], "the second tab stays with its reviewed choices");
	x.ok((await text(b)).includes("pwd"), "the reviewed command remains visible");
	await b.p.click("#setup-no a");
	await b.waitView("home");
	x.eq(await b.p.evaluate("document.querySelectorAll('#home h2').length"), 1, "only the first machine exists");
}

async function file(x: Bench, cut = false): Promise<void> {
	let t = await open(x);
	const commands = ["id -un >> setup-proof", ...(cut ? ["if [ ! -e began ]; then touch began && sync && echo interrupt-here && sleep 120; fi"] : []), "pwd >> setup-proof", "printf '%s\\n' 'café' >> setup-proof"];
	const recipe = { bunix: 1, system: "debian", features: [], settings: { title: "Lab" }, packages: ["dash"], commands };
	const path = join(x.dir, "lab.bunix.json");
	writeFileSync(path, JSON.stringify(recipe), "utf8");
	await pickRecipe(t, path);
	const review = await text(t);
	for (const line of commands) x.ok(review.includes(line), "the full command is visible");
	x.match(review, /run twice/);
	x.eq(await t.p.evaluate("bunix.machines.unfinished().then(xs => xs.length)"), 0, "nothing installed before consent");
	await t.p.click("#setup-next");
	if (cut) {
		await reach(x, t, "commands", "bunix.record.setup.nextCommand === 1 && document.querySelector('#setup-say pre').textContent.split('\\n').includes('interrupt-here')");
		x.b.kill("browser");
		await x.b.gone();
		await x.browser();
		t = await open(x, "kill");
	}
	await ready(x, t);
	await t.p.click("#setup-next");
	await t.waitRunning();
	x.eq(await t.must("cat /home/user/setup-proof"), "user\n/home/user\ncafé", "each completed command ran once in the user's home");
	x.eq(await t.must("dpkg-query -W -f='${Status}' dash"), "install ok installed", "the named package");
	await t.p.click("#m-more");
	const [download] = await Promise.all([t.p.waitForEvent("download"), t.p.click("[data-do=recipe]")]);
	const saved = join(x.dir, "saved.bunix.json");
	await download.saveAs(saved);
	const doc = JSON.parse(readFileSync(saved, "utf8"));
	x.eq([doc.bunix, doc.system, doc.features, doc.settings.title, doc.commands], [1, "debian", [], "Lab", commands], "exported recipe");
	x.ok(doc.packages.includes("dash"), "the saved package choice");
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
	programs: { run: programs },
	second: { run: second },
	systems: { run: systems },
	pictures: { run: pictures },
	visits: { run: visits },
	"visits-ack": { run: visitsAck },
	quick: { async run(x) {
		const t = await open(x);
		await press(x, t, ["welcome"]);
		await works(x, t, x.s.main.features ? Object.keys(x.s.main.features).filter((f) => x.s.main.features![f]!.recommended) : []);
	} },
	choose: { run: (x) => choose(x, "tools") },
	python: { run: (x) => choose(x, "python") },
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
		await works(x, t, []);
	} },
	late: { options: LINE, async run(x) {
		const t = await open(x);
		await t.p.click("#setup-own");
		await until(t, "the page of the programs", "document.getElementById('setup').dataset.page === 'features'", 20_000);
		await t.p.click("#feature-tools");
		for (const p of ["features", "pc", "summary"]) {
			x.eq(await page(t), p, "the page");
			await t.p.click("#setup button.main");
		}
		for (const state of ["starting", "features"]) {
			await reach(x, t, state, "true");
			x.s.down = true;
			await x.b.ctx.setOffline(true);
			await sleep(20_000);
			x.note(`20 s without a line in ${state}: at ${await step(t)}, "${await t.p.evaluate("document.querySelector('.trouble:not([hidden])')?.innerText ?? ''")}"`);
			x.s.down = false;
			await x.b.ctx.setOffline(false);
		}
		await ready(x, t);
		await works(x, t, ["tools"]);
	} },
	early: { options: { rate: 20e6 / 8, rtt: 40, brotli: true }, async run(x) {
		const t = await open(x), t0 = Date.now();
		await t.p.click("#setup button.main");
		await ready(x, t);
		x.match(await t.p.textContent("#setup-rest"), /still downloads \d+ MB/);
		await t.p.click("#setup button.main");
		await t.waitRunning();
		await t.must("echo early >/home/user/file; sync");
		x.note(`20 Mbit/s, 40 ms: ${((Date.now() - t0) / 1000).toFixed(1)} s and ${(x.s.bytes / 1e6).toFixed(0)} MB from the click to the first command`);
		await until(t, "all files", "document.body.dataset.offline === 'ready'", 5 * 60_000);
		x.note(`all files are here after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
		await leave(x, t);
		await x.browser();
		x.s.down = true;
		await x.b.ctx.setOffline(true);
		const again = await open(x);
		await again.waitRunning();
		x.eq(await again.must("cat /home/user/file"), "early", "the file of the user, without internet");
	} },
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
		await works(x, t, []);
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

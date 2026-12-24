// SPDX-License-Identifier: 0BSD
// What the browser cases of setup have in common: the pages as a person goes
// through them, the wait for a state, and what must be true at the end.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Bench } from "./case.ts";
import { sleep, Tab } from "./site.ts";
export const page = (t: Tab) => t.p.evaluate("document.getElementById('setup').dataset.page ?? ''") as Promise<string>;

export const step = (t: Tab) => t.p.evaluate("document.body.dataset.sceneStep ?? ''") as Promise<string>;

export const text = (t: Tab) => t.p.evaluate("document.getElementById('setup').innerText") as Promise<string>;

export const log = (t: Tab) => t.p.evaluate("bunix.log.join('\\n')") as Promise<string>;

/** Wait for something on the page. It ends at once when setup needs the user, or the page shows a problem. */
export async function until(t: Tab, what: string, js: string, ms: number): Promise<void> {
	for (const end = Date.now() + ms; ;) {
		const [ok, bad] = await t.p.evaluate(`[!!(${js}), document.body.dataset.view === "problem" || !!document.querySelector(".trouble:not([hidden]) button")]`) as [boolean, boolean];
		if (ok) return;
		if (bad || Date.now() > end) throw new Error(`${bad ? "a problem" : `${ms} ms`} before: ${what}\nthe page "${await page(t)}": ${(await text(t)).slice(0, 400)}\n${await t.p.evaluate("document.querySelector('.trouble')?.innerText + '\\n--- Linux says\\n' + (document.querySelector('#setup-say pre')?.textContent ?? '').slice(-3000)")}\n---\n${await log(t)}`);
		await sleep(100);
	}
}

/** The count of bytes on the page: now, and the least that it said since the last call with a watch. */
export const loaded = async (t: Tab): Promise<{ now: number; least: number }> => t.p.evaluate(`(() => {
	const w = globalThis.watchBytes ??= (() => { const x = { now: 0, least: Infinity }; bunix.setup.onBytes = (n) => { x.now = n; x.least = Math.min(x.least, n); }; return x; })();
	const out = { now: bunix.record?.setup?.loaded.done ?? w.now, least: w.least }; w.least = Infinity; return out; })()`) as Promise<{ now: number; least: number }>;

/**
 * Open the page. `after`: the browser was killed before. Then Edge brings the
 * old tab back by itself, and setup goes on there: a second tab would only say
 * that another one has it.
 */
export async function open(x: Bench, after: "kill" | "" = ""): Promise<Tab> {
	x.s.asked = [];
	let t: Tab | null = null;
	for (const end = Date.now() + (after && process.platform === "win32" ? 1500 : 0); !t && Date.now() < end; await sleep(50)) {
		const p = x.b.ctx.pages().find((y) => (y as unknown as { url(): string }).url().startsWith(x.s.url));
		if (p) t = new Tab(p, x.s);
	}
	t ??= await x.tab();
	await t.waitFor("!!globalThis.bunix").catch(async (e: Error) => {
		throw new Error(`the page did not start; the server was asked for ${x.s.asked.join(" ")}`, { cause: e });
	});
	await until(t, "a page", "['setup', 'machine'].includes(document.body.dataset.view)", 60_000);
	return t;
}

/** The programs of the recommended setup on this PC. With 4 GB or less there is no desktop in it. */
export async function usual(x: Bench, t: Tab): Promise<string[]> {
	const all = x.s.main.features ?? {}, small = await t.p.evaluate("navigator.deviceMemory <= 4");
	return Object.keys(all).filter((id) => all[id]!.recommended && !(small && (id === "desktop" || all[id]!.needs.includes("desktop"))));
}

/** From the first page to the page `to`, as a person who chooses: the main button of each page, or "Text only" where the page asks for it. */
export async function own(t: Tab, to: string, use: "as it is" | "terminal" = "as it is"): Promise<void> {
	await t.p.click("#setup-own");
	for (let was = "welcome"; ;) {
		await until(t, `a page after ${was}`, `document.getElementById("setup").dataset.page !== ${JSON.stringify(was)}`, 20_000);
		if ((was = await page(t)) === to) return;
		if (["summary", "progress"].includes(was)) throw new Error(`the page ${to} did not come before ${was}`);
		if (was === "use" && use === "terminal") await t.p.click("#use-terminal");
		await t.p.click("#setup button.main");
	}
}

/** Press the main button until Linux is installed, and say how long each state took. */
export async function press(x: Bench, t: Tab, pages: string[]): Promise<void> {
	for (const p of pages) {
		x.eq(await page(t), p, "the page");
		await t.p.click("#setup button.main");
	}
	await ready(x, t);
}

export async function ready(x: Bench, t: Tab): Promise<void> {
	const times: string[] = [];
	let now = "", at = Date.now();
	for (const end = at + 20 * 60_000; await page(t) !== "ready";) {
		const s = await step(t);
		if (s !== now) {
			if (now) times.push(`${now} ${((Date.now() - at) / 1000).toFixed(1)} s`);
			now = s;
			at = Date.now();
		}
		await until(t, "the end of the setup", `document.getElementById("setup").dataset.page === "ready" || document.body.dataset.sceneStep !== ${JSON.stringify(s)}`, end - Date.now());
	}
	x.note(`${times.join(", ")}; ${(x.s.bytes / 1e6).toFixed(0)} MB from the site`);
	for (const l of (await log(t)).split("\n")) if (/setup: check: /.test(l)) x.note(l);
}

/** What the user gets: the machine that setup made works, it has these features and no others, and the next visit goes on from it. */
export async function works(x: Bench, t: Tab, features: string[]): Promise<void> {
	x.match(await text(t), /Linux is ready/);
	x.match(await text(t), /bunix-debian-13\.8-(terminal|dev|desktop)/);
	x.match(await log(t), /setup: ready, it went on from the saved memory/);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	const first = await t.waitText(/user@bunix:~\$ ?$/);
	x.eq(await t.p.evaluate("document.getElementById('m-desktop').checkVisibility()"), features.includes("desktop"), "the button that opens the desktop is there for a Linux with one, and only for that");
	x.ok((first.match(/login: user|Welcome to your Linux/g) ?? []).length <= 1, `the terminal has the text of one start only: ${first}`);
	x.eq((first.match(/user@\S+:/g) ?? []).filter((y) => y !== "user@bunix:"), [], "prompts with an old name");
	await t.type("echo $((6*7)) >made; hostname; id -un");
	await t.waitText(/\nbunix\nuser\n/);
	x.eq(await t.must("systemctl is-system-running || systemctl --failed --no-legend --plain"), "running", "systemd");
	x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && echo good"), "good", "the packages");
	// A zone can have two names (Asia/Katmandu and Asia/Kathmandu), and the browser knows both.
	const zone = (await t.must("readlink /etc/localtime")).replace("/usr/share/zoneinfo/", "");
	x.ok(await t.p.evaluate(`((z) => z(${JSON.stringify(zone)}) === z())((timeZone) => new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone)`), `the time zone: ${zone}`);
	const r = await t.p.evaluate("bunix.record") as { state: string; setup?: unknown; name: string; features?: string[] };
	x.eq([...r.features ?? []].sort(), [...new Set(features)].sort(), "exactly what was chosen");
	x.eq([r.state, r.setup ?? null, r.name], ["ready", null, `bunix-debian-13.8-${features.includes("desktop") ? "desktop" : features.some((f) => ["python", "node", "code"].includes(f)) ? "dev" : "terminal"}`], "the record");
	for (const f of features) {
		const [file, ...args] = x.s.main.features![f]!.check!;
		const ran = await t.p.evaluate(async ([file, args]) => (globalThis as never as { bunix: { session: { machine: { exec(o: object): Promise<{ exitCode: number }> } } } }).bunix.session.machine.exec({ file, args, user: "user", timeout: 120_000 }), [file === "sh" ? "/bin/sh" : `/usr/bin/${file}`, args] as const);
		x.eq(ran.exitCode, 0, f);
	}
	// The user closes the browser after a while, and Linux goes on at the next visit.
	await until(t, "a save after the last work", "bunix.session.machine.stats?.saved", 60_000);
	await leave(x, t);
	await x.browser();
	const t0 = Date.now(), again = await open(x);
	await again.waitRunning();
	x.note(`the next visit: ${Date.now() - t0} ms from the address to Linux`);
	x.eq(await again.must("cat /home/user/made"), "42", "the file of the user");
}

/** The states and what is done in each before the kill: the first moment, and one in the middle of the work. */
export const CUTS: [string, string][] = [
	["loading", "(bunix.record?.setup?.loaded.done ?? 0) > 10e6"], ["starting", "true"], ["settings", "true"],
	["features", "/Unpacking|Setting up/.test(document.querySelector('#setup-say pre').textContent)"], ["features", "/Setting up/.test(document.querySelector('#setup-say pre').textContent)"], ["checking", "true"], ["saving", "true"], ["reopening", "true"],
];

/** Through all pages, with one feature more: beside what is recommended, or in a Linux with text only. */
export async function choose(x: Bench, feature: string, use: "as it is" | "terminal"): Promise<void> {
	const t = await open(x);
	await own(t, "features", use);
	if (!await t.p.evaluate(`!!document.getElementById("feature-${feature}")`)) {
		throw new Error(`the page does not offer ${feature}${await t.p.evaluate("bunix.hasRelay") ? "" : ": this site has no relay (config.json), and without one it leaves out what needs the internet"}\n${await text(t)}`);
	}
	await t.p.click(`#feature-${feature}`);
	await press(x, t, ["features", "pc", "summary"]);
	await works(x, t, [...use === "terminal" ? [] : await usual(x, t), feature]);
}

/** Close the tab as a user does. The page saves Linux then, and can ask the browser to wait: the user says yes. */
export async function leave(x: Bench, t: Tab): Promise<void> {
	(t.p as unknown as { on(e: "dialog", f: (d: { accept(): Promise<void> }) => void): void }).on("dialog", (d) => void d.accept().catch(() => {}));
	await Promise.all([t.p.waitForEvent("close", { timeout: 30_000 }), t.p.close({ runBeforeUnload: true })]);
	await x.b.close();
}

/** Wait until setup is in this state. The page looks each 10 ms and calls out, because on a fast machine a state can be over in 200 ms. */
export async function reach(x: Bench, t: Tab, state: string, when: string): Promise<void> {
	const call = `cut here ${Math.random()}`, called = () => x.b.console.some((l) => l.includes(call));
	await t.p.evaluate(`void (globalThis.cutTimer = setInterval(() => { if (document.body.dataset.sceneStep === ${JSON.stringify(state)} && (${when})) { clearInterval(globalThis.cutTimer); console.log(${JSON.stringify(call)}); } }, 10))`);
	for (const end = Date.now() + 10 * 60_000; !called(); await sleep(10)) {
		const [is, bad] = await t.p.evaluate(`[document.getElementById("setup").dataset.page, document.body.dataset.view === "problem" || !!document.querySelector(".trouble:not([hidden]) button")]`) as [string, boolean];
		if (called()) break;
		if (is === "ready" || bad || Date.now() > end) throw new Error(`${is === "ready" ? "setup has ended" : bad ? "a problem" : "10 minutes"} before the state ${state}\n${await text(t)}\n${await log(t)}`);
	}
}

/** A picture of the page as it is, light and dark, for a laptop and for a phone, when PICTURES names a directory. */
export async function picture(t: Tab, name: string): Promise<void> {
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

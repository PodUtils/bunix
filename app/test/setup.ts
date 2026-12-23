// SPDX-License-Identifier: 0BSD
// Setup as a person who has never seen Linux does it: only the main button of
// each page is pressed.   node test/setup.ts [CASE...]
//
//   quick     the recommended setup, from the first page to a Linux that works, and the next visit
//   choose    each page with its main button, and one feature
//   kill      the browser is killed in each state, and the next visit goes on

import { main, type Bench } from "./case.ts";
import { kitHooks } from "./kit.ts";
import { sleep, type Tab } from "./site.ts";

const page = (t: Tab) => t.p.evaluate("document.getElementById('setup').dataset.page ?? ''") as Promise<string>;
const step = (t: Tab) => t.p.evaluate("document.body.dataset.sceneStep ?? ''") as Promise<string>;
const text = (t: Tab) => t.p.evaluate("document.getElementById('setup').innerText") as Promise<string>;
const log = (t: Tab) => t.p.evaluate("bunix.log.join('\\n')") as Promise<string>;

/** Wait for something on the page. It ends at once when setup needs the user, or the page shows a problem. */
async function until(t: Tab, what: string, js: string, ms: number): Promise<void> {
	for (const end = Date.now() + ms; ;) {
		const [ok, bad] = await t.p.evaluate(`[!!(${js}), document.body.dataset.view === "problem" || !!document.querySelector(".trouble:not([hidden]) button")]`) as [boolean, boolean];
		if (ok) return;
		if (bad || Date.now() > end) throw new Error(`${bad ? "a problem" : `${ms} ms`} before: ${what}\n${await t.p.evaluate("document.querySelector('.trouble')?.innerText + '\\n--- Linux says\\n' + (document.querySelector('#setup-say pre')?.textContent ?? '').slice(-3000)")}\n---\n${await log(t)}`);
		await sleep(100);
	}
}

async function open(x: Bench): Promise<Tab> {
	x.s.asked = [];
	const t = await x.tab(kitHooks(x.s.release));
	try {
		await t.p.waitForFunction("globalThis.bunix", null, { timeout: 60_000, polling: 100 });
	} catch (e) {
		const at = await t.p.evaluate("({ at: document.readyState, sw: navigator.serviceWorker?.controller?.state ?? null, files: performance.getEntriesByType('resource').map((r) => [r.name, r.responseStatus, Math.round(r.duration)]) })");
		throw new Error(`the page did not start: ${JSON.stringify(at)}; the server was asked for ${x.s.asked.join(" ")}`, { cause: e });
	}
	await until(t, "a page", "['setup', 'machine'].includes(document.body.dataset.view)", 60_000);
	return t;
}

/** Press the main button until Linux is installed, and say how long each state took. */
async function press(x: Bench, t: Tab, pages: string[]): Promise<void> {
	for (const p of pages) {
		x.eq(await page(t), p, "the page");
		await t.p.click("#setup button.main");
	}
	await ready(x, t);
}
async function ready(x: Bench, t: Tab): Promise<void> {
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
}

/** What the user gets: the machine that setup made works, and the next visit goes on from it. */
async function works(x: Bench, t: Tab, features: string[]): Promise<void> {
	x.match(await text(t), /Linux is ready/);
	x.match(await log(t), /setup: ready, it went on from the saved memory/);
	await t.p.click("#setup button.main");
	await t.waitRunning();
	await t.waitText(/user@bunix:~\$ ?$/);
	await t.type("echo $((6*7)) >made; hostname; id -un");
	await t.waitText(/\nbunix\nuser\n/);
	x.eq(await t.must("systemctl is-system-running"), "running", "systemd");
	x.eq(await t.must("dpkg --audit; apt-get check >/dev/null && echo good"), "good", "the packages");
	x.eq(await t.must("readlink /etc/localtime"), `/usr/share/zoneinfo/${await t.p.evaluate("bunix.setup.constructor.name && Intl.DateTimeFormat().resolvedOptions().timeZone === 'UTC' ? 'Etc/UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone")}`, "the time zone");
	const r = await t.p.evaluate("bunix.record") as { state: string; setup?: unknown; name: string };
	x.eq([r.state, r.setup ?? null, r.name], ["ready", null, `bunix-debian-13.8-${features.some((f) => ["python", "node", "code"].includes(f)) ? "dev" : "terminal"}`], "the record");
	for (const f of features) {
		const [file, ...args] = x.s.main.features![f]!.check!;
		const ran = await t.p.evaluate(async ([file, args]) => (globalThis as never as { bunix: { session: { machine: { exec(o: object): Promise<{ exitCode: number }> } } } }).bunix.session.machine.exec({ file, args, user: "user", timeout: 120_000 }), [`/usr/bin/${file}`, args] as const);
		x.eq(ran.exitCode, 0, f);
	}
	// The user closes the browser after a while.
	await until(t, "a save after the last work", "bunix.session.machine.stats?.saved", 60_000);
	await x.b.close();
	await x.browser();
	const t0 = Date.now(), again = await open(x), seen = await again.waitRunning();
	x.eq(seen.how, "resumed", "the next visit goes on from the saved memory");
	x.note(`the next visit: ${Date.now() - t0} ms from the address to Linux`);
	x.eq(await again.must("cat /home/user/made"), "42", "the file of the user");
}

/** The states and what is done in each before the kill: the first moment, and one in the middle of the work. */
const CUTS: [string, string][] = [
	["loading", "bunix.setup && document.querySelector('[data-step=loading] .step-more')?.textContent && document.getElementById('setup-bar').value > 60"], ["starting", "true"], ["settings", "true"],
	["features", "/Unpacking|Setting up/.test(document.querySelector('#setup-say pre').textContent)"], ["features", "/Setting up/.test(document.querySelector('#setup-say pre').textContent)"], ["checking", "true"], ["saving", "true"], ["reopening", "true"],
];

await main({
	quick: { async run(x) {
		const t = await open(x);
		await press(x, t, ["welcome"]);
		await works(x, t, x.s.main.features ? Object.keys(x.s.main.features).filter((f) => x.s.main.features![f]!.recommended) : []);
	} },
	choose: { async run(x) {
		const t = await open(x);
		await t.p.click("#setup-own");
		await until(t, "the page of the programs", "document.getElementById('setup').dataset.page === 'features'", 5000);
		await t.p.click("#feature-python");
		await press(x, t, ["features", "pc", "summary"]);
		await works(x, t, ["python"]);
	} },
	kill: { async run(x) {
		let t = await open(x);
		await t.p.click("#setup-own");
		await t.p.click("#feature-python");
		for (const p of ["features", "pc", "summary"]) {
			x.eq(await page(t), p, "the page");
			await t.p.click("#setup button.main");
		}
		const id = await (async () => { await until(t, "the record", "bunix.record?.id", 10_000); return t.p.evaluate("bunix.record.id"); })();
		for (const [state, when] of CUTS) {
			await until(t, `the state ${state}`, `document.body.dataset.sceneStep === ${JSON.stringify(state)} && (${when})`, 10 * 60_000);
			x.b.kill("browser");
			await x.b.gone();
			await x.browser();
			t = await open(x);
			x.eq(await t.p.evaluate("bunix.record?.id"), id, `after the kill in ${state}: the same machine`);
			x.eq(await page(t), "progress", `after the kill in ${state}: setup goes on by itself`);
			x.note(`killed in ${state}: goes on at ${await step(t)}`);
		}
		await ready(x, t);
		x.eq(await t.p.evaluate("bunix.machines.list().then((l) => l.length)"), 1, "machines");
		await works(x, t, ["python"]);
	} },
});

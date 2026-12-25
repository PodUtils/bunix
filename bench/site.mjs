// SPDX-License-Identifier: 0BSD
// What a new user of the web page sees: the time and the bytes from the click
// on "Start Linux" to the first answered command, and the second visit.
//
//   node site.mjs [--url URL] [--rounds 5] [--lines 0/0,20/40] [--profile L4]
//
// A line is MBIT/RTT_MS; 0/0 has no limit (lib/line.mjs). Each round has a new
// profile of the browser for each line. One round:
//
//   first visit    open the page, click "start", wait for the prompt, type a
//                  command, wait for its answer; then write a file and wait
//                  until the page has loaded the rest of its files
//   second visit   the machine was quiet for 40 s, and the browser was closed.
//                  Open the page again, with a cold file cache
//   third visit    the browser was closed one second after a write
//
//   node site.mjs --interrupted
//
// A first visit that ends while the page still loads, a second one that can
// load the rest, and a third one without a network that reads each file.
//
//   node site.mjs --returns 20 [--offline] [--quiet 40]
//
// One first visit, then 20 later ones, each with a new process of the browser
// and a cold file cache, with or without a network. The value is the time from
// the page load to an answered command. The table splits it: the page until the
// machine starts, and from there to the prompt, with the parts that the guest
// itself reports for its kernel and systemd.
//
// The times are of the clock of this host, from the mouse event to the frame
// that shows the answer. The browser is headless.
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { findChrome, launch } from "./lib/browser.mjs";
import { hostInfo, now, sleep } from "./lib/host.mjs";
import { Line } from "./lib/line.mjs";
import { PROFILES } from "./lib/profiles.mjs";
import { median, quantile } from "./lib/stats.mjs";
import { cleanUp, dropCache, guard, keepAway, lockFile, programVersion, remove, watch } from "./lib/system.mjs";

const PROMPT = "/[$#] ?$/";
/** The text of the terminal, without empty lines at its end. */
const SCREEN = '(document.querySelector("#term .xterm-rows")?.innerText ?? "").replace(/\\u00a0/g, " ").trimEnd()';
let QUIET_MS = 40_000;

/**
 * The page tells its parts with events what it does. This copy of the events
 * "log" and "ready" says why a machine went on or booted. It costs one test of a
 * string for each event of the page itself.
 */
const LISTEN = `{ const say = EventTarget.prototype.dispatchEvent; globalThis.siteLog = [];
EventTarget.prototype.dispatchEvent = function (e) {
	if (e.type === "log" && siteLog.length < 200) siteLog.push(Math.round(performance.now()) + " " + e.detail);
	if (e.type === "step" && e.detail === "ready") siteLog.push(Math.round(performance.now()) + " ready: " + this.how + ", " + (this.why?.code ? this.why.code + " " + (this.why.detail ?? "") : this.why ?? "") + ", " + Math.round(this.readyMs) + " ms");
	return say.call(this, e);
}; }`;

/** Wait in the page, frame by frame, until the expression is true. */
async function until(page, expression, what, timeoutMs) {
	const end = now() + timeoutMs;
	for (;;) {
		try {
			// A navigation ends the promise, so ask again.
			const left = end - now();
			if (left <= 0) break;
			const ok = await page.evaluate(`new Promise((done) => { const t = performance.now(); const f = () => { let v = false; try { v = Boolean(${expression}); } catch {} if (v) done(true); else if (performance.now() - t > ${Math.min(left, 20_000)}) done(false); else requestAnimationFrame(f); }; f(); })`, 60_000);
			if (ok) return now();
		} catch (e) {
			if (!/context|navigat|Inspected target/i.test(e.message)) throw e;
			await sleep(20);
		}
	}
	const seen = await page.evaluate(`JSON.stringify({ view: document.body.dataset.view, machine: document.body.dataset.machine, text: document.body.innerText.slice(0, 600), screen: ${SCREEN}.slice(-600) })`).catch((e) => e.message);
	throw new Error(`${what}: not in ${timeoutMs / 1000} s. ${seen}`);
}

export async function key(page, c) {
	const event = c === "\n" ? { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } : { key: c, text: c };
	await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...event });
	await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event, text: undefined });
}

let marker = 0;
/** Type one command and wait for its answer; the result has the time and the output. */
export async function command(page, cmd, timeoutMs = 120_000) {
	const n = 1000 + ++marker;
	// The typed line has another text than the answer.
	for (const c of `echo; ${cmd}; echo Z$((${n}*7))Z`) await key(page, c);
	const sent = now();
	await key(page, "\n");
	const at = await until(page, `${SCREEN}.includes("Z${n * 7}Z")`, cmd, timeoutMs);
	const screen = await page.evaluate(SCREEN);
	const lines = screen.slice(0, screen.lastIndexOf(`Z${n * 7}Z`)).split("\n").map((l) => l.trimEnd());
	const typed = lines.findLastIndex((l) => l.includes(`Z$((`) || l.includes(`*7))Z`));
	return { at, sent, output: lines.slice(typed + 1).filter(Boolean).join("\n") };
}

async function click(page, selector) {
	const { x, y } = await page.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
	const at = { x, y, button: "left", clickCount: 1 };
	await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
	const t = now();
	await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
	return t;
}

/** One visit. first: the page shows its button; later it starts by itself. */
export async function visit({ env, dataDir, url, line: options, first, work }) {
	const line = await new Line(options).open();
	const host = new URL(url).hostname;
	const site = () => line.hosts.get(host)?.down ?? 0;
	const all = () => Object.values(line.bytes()).reduce((a, b) => a + b, 0);
	const faults = [];
	let browser;
	try {
		browser = await launch({ ...env, dataDir, flags: [line.flag, "--proxy-bypass-list=<-loopback>"] });
		const { page } = browser;
		page.listeners.push((method, p) => {
			if (method === "Runtime.exceptionThrown") faults.push(p.exceptionDetails.exception?.description?.slice(0, 300) ?? p.exceptionDetails.text);
			if (method === "Log.entryAdded" && p.entry.level === "error") faults.push(`${p.entry.text} ${p.entry.url ?? ""}`.slice(0, 300));
		});
		await page.send("Runtime.enable");
		await page.send("Log.enable");
		await page.send("Page.enable");
		await page.send("Page.addScriptToEvaluateOnNewDocument", { source: LISTEN });
		await page.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
		// The first requests of the browser itself are not a part of the visit.
		await sleep(3000);
		const stop = await watch(env.profile.cpus, () => browser.group.cpuUs());
		const r = { line: options, first, marks: {}, bytes: {} };
		const mark = (name, at = now()) => {
			r.marks[name] = at - t0;
			r.bytes[name] = { site: site(), all: all() };
		};
		let t0 = now();
		await page.send("Page.navigate", { url });
		if (first) {
			// The first page is one button, or a setup whose main button is all that a new user needs.
			const shown = (at) => `[...document.querySelectorAll(${JSON.stringify(at)})].some((b) => b.getClientRects().length && !b.disabled)`, MAIN = "#setup button.main";
			mark("button", await until(page, `document.body.dataset.view === "front" && ${shown("#start")} || document.body.dataset.view === "setup" && ${shown(MAIN)}`, "the first button", 120_000));
			await sleep(500);
			r.bytesBeforeClick = { site: site(), all: all() };
			const setup = await page.evaluate("document.body.dataset.view") === "setup";
			// The recommended setup is another thing in each version: text only, or a desktop with a browser. So a comparison
			// installs the same in both, a Linux for text with its usual programs. BENCH_SETUP=recommended takes the main button.
			if (setup && process.env.BENCH_SETUP !== "recommended" && await page.evaluate(shown("#setup-own"))) {
				const at = () => page.evaluate("document.getElementById('setup').dataset.page"), next = async (selector, from) => {
					await click(page, selector);
					await until(page, `document.getElementById("setup").dataset.page !== ${JSON.stringify(from)} && ${shown(MAIN)}`, `the page after ${from}`, 30_000);
				};
				await next("#setup-own", await at());
				for (let p; (p = await at()) !== "summary";) {
					if (p === "use") await page.evaluate("document.getElementById('use-terminal').click()");
					await next(MAIN, p);
				}
			}
			t0 = await click(page, setup ? MAIN : "#start");
			if (setup) {
				mark("setup", await until(page, `document.getElementById("setup").dataset.page === "ready" && ${shown(MAIN)}`, "the end of setup", 1_200_000));
				await click(page, MAIN);
			}
		}
		mark("prompt", await until(page, `document.body.dataset.view === "machine" && ${PROMPT}.test(${SCREEN})`, "the prompt", 600_000));
		const answer = await command(page, "uname -srm", 300_000);
		mark("answer", answer.at);
		r.answer = answer.output;
		r.noise = await stop();
		if (!/^Linux .* aarch64$/m.test(r.answer)) throw new Error(`false answer: ${r.answer}`);
		r.usage = await browser.group.usage();
		Object.assign(r, await work({ page, line, host, t0, usage: () => browser.group.usage() }));
		r.usageEnd = await browser.group.usage();
		r.hosts = Object.fromEntries([...line.hosts].map(([h, c]) => [h, { ...c, lastAt: undefined }]));
		r.faults = faults;
		r.log = await page.evaluate("globalThis.siteLog ?? []");
		await browser.close();
		browser = null;
		return r;
	} catch (e) {
		if (browser) {
			const shot = await browser.page.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
			if (shot) writeFileSync(join(env.out, `fault-${Date.now()}.png`), Buffer.from(shot.data, "base64"));
			await browser.kill();
		}
		e.message += `\nfaults of the page: ${faults.slice(0, 5).join(" | ")}`;
		throw e;
	} finally {
		await line.close();
	}
}

/** Wait until the site sent nothing for 10 s. */
async function loaded(line, host, t0) {
	for (const end = now() + 600_000; now() < end; await sleep(500)) {
		const c = line.hosts.get(host);
		if (now() - (c?.lastAt ?? t0) > 10_000) return { allMs: (c?.lastAt ?? t0) - t0, allBytes: c?.down ?? 0 };
	}
	return { allMs: null, allBytes: line.hosts.get(host)?.down };
}

/** The visits go to the list as they end, so a fault of a later one keeps the earlier ones. */
async function round(env, url, options, number, visits) {
	const dataDir = join(env.runDir, "site");
	await remove(dataDir);
	const one = (first, work) => visit({ env, dataDir, url, line: options, first, work });
	const kept = [`kept-${number}-a`, `kept-${number}-b`];
	const again = async (page, file) => ({
		// A shell variable is there only when the machine went on from its saved memory.
		how: (await command(page, "echo V${KEEP}V")).output.includes("VmemoryV") ? "went on" : "booted",
		fileKept: (await command(page, "cat ~/note")).output.trim() === file,
	});
	visits.push(await one(true, async ({ page, line, host, t0 }) => {
		await command(page, `KEEP=memory; echo ${kept[0]} >~/note; sync`);
		const all = await loaded(line, host, t0);
		await sleep(QUIET_MS);
		return all;
	}));
	await dropCache(dataDir);
	visits.push(await one(false, async ({ page }) => {
		const state = await again(page, kept[0]);
		await command(page, `echo ${kept[1]} >~/note; sync`);
		await sleep(1000);
		return state;
	}));
	await dropCache(dataDir);
	visits.push(await one(false, ({ page }) => again(page, kept[1])));
	await remove(dataDir);
}

/** One first visit, then n later visits of the same profile. */
async function returns(env, url, { n, offline }, visits) {
	const dataDir = join(env.runDir, "site");
	await remove(dataDir);
	const one = (first, work, line = {}) => visit({ env, dataDir, url, line, first, work });
	visits.push(await one(true, async ({ page, line, host, t0 }) => {
		await command(page, "KEEP=memory; echo kept >~/note; sync");
		const all = await loaded(line, host, t0);
		await sleep(QUIET_MS);
		return all;
	}));
	for (let i = 0; i < n; i++) {
		await dropCache(dataDir);
		const later = one(false, async ({ page }) => {
			const how = (await command(page, "echo V${KEEP}V")).output.includes("VmemoryV") ? "went on" : "booted";
			const fileKept = (await command(page, "cat ~/note")).output.trim() === "kept";
			// The guest tells how its own boot divides: kernel, systemd.
			const text = (await command(page, "systemd-analyze time | head -n 1")).output;
			const part = (name) => {
				const m = new RegExp(`(?:(\\d+)min )?([\\d.]+)(ms|s) \\(${name}\\)`).exec(text.replaceAll("\n", " "));
				return m ? Number(m[1] ?? 0) * 60_000 + Number(m[2]) * (m[3] === "s" ? 1000 : 1) : null;
			};
			if (how === "booted") await command(page, "KEEP=memory");
			await sleep(QUIET_MS);
			return { how, fileKept, guest: { text, kernel: part("kernel"), userspace: part("userspace") } };
		}, { offline });
		visits.push(await later.catch((e) => ({ error: e.message.split("\n")[0].slice(0, 300) })));
	}
	await remove(dataDir);
}

/**
 * Is the copy of the image complete? The first visit ends while the page still
 * loads the image. The second one has time to load the rest. The third one has
 * no network, and its guest reads each file of the image: a part that is
 * missing gives a read error.
 */
async function interrupted(env, url, visits) {
	const dataDir = join(env.runDir, "site");
	await remove(dataDir);
	// The messages of find and cat; the contents go away. A file that this user
	// may not read is counted apart: it says nothing about its part of the image.
	const read = 'find / -xdev -type f -size +0c -exec cat -- {} + 2>&1 >/dev/null | grep -v "Permission denied" | head -n 3; echo "read faults $(find / -xdev -type f -size +0c -exec cat -- {} + 2>&1 >/dev/null | grep -vc "Permission denied"), files $(find / -xdev -type f -size +0c 2>/dev/null | wc -l)"';
	visits.push(await visit({ env, dataDir, url, line: { mbit: 20, rttMs: 40 }, first: true, work: async ({ line, host }) => {
		await sleep(5000);
		return { step: "broken off 5 s after the first answer, 20 Mbit/s", loaded: line.hosts.get(host).down };
	} }));
	visits.push(await visit({ env, dataDir, url, line: {}, first: false, work: async ({ line, host, t0 }) => {
		const all = await loaded(line, host, t0);
		await sleep(QUIET_MS);
		return { step: "with the network, until the site sent nothing for 10 s and more", loaded: line.hosts.get(host)?.down ?? 0, ...all };
	} }));
	visits.push(await visit({ env, dataDir, url, line: { offline: true }, first: false, work: async ({ page }) => {
		const { output } = await command(page, read, 900_000);
		const [, faults, files] = /read faults (\d+), files (\d+)/.exec(output) ?? [];
		if (faults !== "0" || !(files > 1000)) throw new Error(`without a network, files could not be read: ${output.slice(-500)}`);
		return { step: "without a network: each file of the guest that this user may read was read", loaded: 0, output };
	} }));
	await remove(dataDir);
}

const interruptedReport = ({ url, site, visits, error }) => `## ${url}, build ${site?.build}: a load that was broken off\n\n${visits.map((v, i) => `${i + 1}. ${v.step}: ${mb(v.loaded)} MB of the site, ${v.marks.answer.toFixed(0)} ms to the first answer.${v.output ? ` Output: ${v.output.replaceAll("\n", "; ")}.` : ""}${v.log.filter((l) => !/ (ready|kept)/.test(l)).slice(0, 4).map((l) => `\n   * ${l}`).join("")}`).join("\n")}\n${error ? `\nERROR: ${error}\n` : ""}`;

function returnsReport({ url, site, visits, error, offline }) {
	const tried = visits.slice(1);
	const later = tried.filter((v) => !v.error);
	const readyAt = (v) => Number(/^(\d+) ready: /m.exec(v.log.join("\n"))?.[1] ?? NaN);
	let md = `## ${url}, build ${site?.build}: ${later.length} good of ${tried.length} later visits${offline ? " without a network" : ""}\n\n| | visits | page load to answer, s | page until the machine starts, s | from there to the prompt, s | a part of it: kernel, s | a part of it: systemd, s |\n| --- | --- | --- | --- | --- | --- | --- |\n`;
	for (const how of ["went on", "booted"]) {
		const v = later.filter((x) => x.how === how);
		const c = (f) => cell(v.map(f).filter(Number.isFinite), s);
		md += `| ${how === "booted" ? "booted" : "went on from the saved memory"} | ${v.length} | ${c((x) => x.marks.answer)} | ${c(readyAt)} | ${c((x) => x.marks.prompt - readyAt(x))} | ${how === "booted" ? c((x) => x.guest.kernel ?? NaN) : "-"} | ${how === "booted" ? c((x) => x.guest.userspace ?? NaN) : "-"} |\n`;
	}
	md += `\nFile kept: ${later.filter((v) => v.fileKept).length} of ${later.length}.${error ? ` ERROR: ${error}` : ""}\n`;
	for (const v of tried.filter((x) => x.error)) md += `* FAILED: ${v.error}\n`;
	for (const l of new Set(later.flatMap((v) => v.log).filter((x) => / ready: /.test(x)).map((x) => x.replace(/^\d+ ready: /, "").replace(/, \d+ ms$/, "").replace(/generation \d+, not \d+/, "another generation")))) md += `* ${l}\n`;
	return md;
}

const s = (ms) => (ms / 1000).toFixed(ms < 9950 ? 2 : 1);
const mb = (b) => (b / 1e6).toFixed(1);
const cell = (values, f) => (values.length ? `${f(median(values))} [${f(quantile(values, 0.25))}, ${f(quantile(values, 0.75))}] ${values.length}` : "-");

/** One table for each build of the site. */
export function siteReport(all) {
	const builds = [...new Set(all.map((r) => r.site?.build))];
	return builds.map((b) => buildReport(all.filter((r) => r.site?.build === b))).join("\n");
}

function buildReport(records) {
	const lines = [...new Set(records.map((r) => r.name))];
	const [r0] = records;
	let md = `## ${r0.url}, build ${r0.site?.build}, ${r0.chrome}\n\n${r0.host.cpu}, ${r0.host.os} ${r0.host.kernel}, profile ${r0.profile}. Median [quartiles] n. Bytes are on the line, with TLS and compression. The delay of the line is added to the real way to the site: ${cell(records.flatMap((r) => r.visits ?? []).flatMap((v) => v.hosts?.[new URL(r0.url).hostname]?.realMs ?? []), (v) => v.toFixed(1))} ms for a connection.\n\n| | ${lines.join(" | ")} |\n| --- |${" --- |".repeat(lines.length)}\n`;
	const row = (title, get, f) => {
		md += `| ${title} | ${lines.map((l) => cell(records.filter((r) => r.name === l).map((r) => get(r)).filter(Number.isFinite), f)).join(" | ")} |\n`;
	};
	const visit = (i) => (r) => r.visits?.[i];
	const [a, b, c] = [0, 1, 2].map(visit);
	row("first: page opened to button, s", (r) => a(r)?.marks.button, s);
	row("**first: click to prompt, s**", (r) => a(r)?.marks.prompt, s);
	row("**first: click to answered command, s**", (r) => a(r)?.marks.answer, s);
	row("bytes of the site before the click, MB", (r) => a(r)?.bytesBeforeClick?.site, mb);
	row("**bytes of the site at the answer, MB**", (r) => a(r)?.bytes.answer.site, mb);
	row("bytes of the site when all is here, MB", (r) => a(r)?.allBytes, mb);
	row("click until all is here, s", (r) => a(r)?.allMs, s);
	row("memory at the answer, MiB", (r) => (a(r)?.usage.footprint ?? NaN) / 1.048576, mb);
	for (const [title, v] of [["second, after a quiet time", b], ["third, closed 1 s after a write", c]]) {
		row(`**${title}: page opened to answered command, s**`, (r) => v(r)?.marks.answer, s);
		row(`${title}: to prompt, s`, (r) => v(r)?.marks.prompt, s);
		row(`${title}: bytes of the site, MB`, (r) => v(r)?.bytes.answer.site, mb);
		md += `| ${title}: went on / booted / file kept | ${lines.map((l) => {
			const good = records.filter((r) => r.name === l).map(v).filter(Boolean);
			return `${good.filter((x) => x.how === "went on").length} / ${good.filter((x) => x.how === "booted").length} / ${good.filter((x) => x.fileKept).length} of ${good.length}`;
		}).join(" | ")} |\n`;
	}
	const why = new Map();
	for (const [i, title] of ["first", "second", "third"].entries())
		for (const l of records.flatMap((r) => r.visits?.[i]?.log ?? []).filter((x) => / ready: /.test(x)).map((x) => `${title}: ${x.replace(/^\d+ ready: /, "").replace(/, \d+ ms$/, "")}`)) why.set(l, (why.get(l) ?? 0) + 1);
	if (why.size) md += `\nHow the page started the machine: ${[...why].map(([w, n]) => `${n} x ${w}`).join("; ")}.\n`;
	const errors = records.filter((r) => r.error);
	md += `\nRounds with an error: ${errors.length} of ${records.length}.${errors.map((r) => `\n* ${r.name}: ${r.error.split("\n")[0].slice(0, 300)}`).join("")}\n`;
	const faults = new Map();
	for (const f of records.flatMap((r) => r.visits ?? []).flatMap((v) => v.faults)) faults.set(f, (faults.get(f) ?? 0) + 1);
	if (faults.size) md += `\nErrors that the page logged: ${[...faults].slice(0, 6).map(([f, n]) => `${n} x \`${f.split("\n")[0]}\``).join("; ")}\n`;
	return md;
}

async function main() {
	const { values: o, positionals } = parseArgs({ allowPositionals: true, options: {
		url: { type: "string", default: "https://bunix.ajam.dev/" }, rounds: { type: "string", default: "5" }, lines: { type: "string", default: "0/0,20/40" },
		profile: { type: "string", default: "L4" }, chrome: { type: "string" }, lock: { type: "string" },
		returns: { type: "string" }, offline: { type: "boolean" }, quiet: { type: "string", default: "40" }, interrupted: { type: "boolean" },
	} });
	QUIET_MS = Number(o.quiet) * 1000;
	if (positionals[0] === "report") {
		console.log(siteReport(positionals.slice(1).flatMap((d) => readdirSync(d).filter((f) => /^\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(d, f), "utf8"))))));
		return 0;
	}
	const work = process.env.BENCH_WORK;
	if (!work) throw new Error("set BENCH_WORK");
	const profile = PROFILES[o.profile];
	const chrome = findChrome(o.chrome);
	const started = new Date().toISOString();
	const out = join(work, "results", `${started.replace(/[:.]/g, "-")}-site`);
	mkdirSync(out, { recursive: true });
	const env = { chrome, profile, out, runDir: join(work, "run") };
	const common = { schema: 1, session: started, url: o.url, profile: o.profile, host: hostInfo(), chrome: await programVersion(chrome) };
	await guard();
	if (profile.cpus) await keepAway(profile.cpus);
	if (o.returns || o.interrupted) {
		const lock = await lockFile(o.lock ?? process.env.BENCH_LOCK ?? join(work, "bench.lock"), { pauseMs: 10_000 });
		const record = { ...common, offline: Boolean(o.offline), quietMs: QUIET_MS, visits: [] };
		try {
			record.site = await (await fetch(new URL("site.json", o.url))).json();
			if (o.interrupted) await interrupted(env, o.url, record.visits);
			else await returns(env, o.url, { n: Number(o.returns), offline: Boolean(o.offline) }, record.visits);
		} catch (e) {
			record.error = e.message;
		} finally {
			await lock.release();
			await cleanUp();
		}
		writeFileSync(join(out, "returns.json"), `${JSON.stringify(record, null, 1)}\n`);
		const md = (o.interrupted ? interruptedReport : returnsReport)(record);
		writeFileSync(join(out, "report.md"), md);
		console.log(`${md}\nresults: ${out}`);
		return record.error ? 2 : 0;
	}
	const lines = o.lines.split(",").map((l) => l.split("/").map(Number)).map(([mbit, rttMs]) => ({ name: mbit ? `${mbit} Mbit/s, ${rttMs} ms` : "no limit", mbit, rttMs }));
	const records = [];
	for (let i = 0; i < Number(o.rounds); i++)
		for (const { name, ...line } of i % 2 ? lines.toReversed() : lines) {
			const lock = await lockFile(o.lock ?? process.env.BENCH_LOCK ?? join(work, "bench.lock"), { pauseMs: 10_000 });
			const record = { ...common, name, line, round: i, started: new Date().toISOString() };
			try {
				// The build can change between two rounds: each record names it.
				record.site = await (await fetch(new URL("site.json", o.url))).json();
				record.visits = [];
				await round(env, o.url, line, i, record.visits);
			} catch (e) {
				record.error = e.message;
			} finally {
				await lock.release();
			}
			writeFileSync(join(out, `${String(records.length).padStart(3, "0")}.json`), `${JSON.stringify(record, null, 1)}\n`);
			records.push(record);
			const [a, b, c] = record.visits ?? [];
			console.log(`round ${i + 1}, ${name}: ${record.error ?? `click to answer ${s(a.marks.answer)} s, ${mb(a.bytes.answer.site)} MB; second ${s(b.marks.answer)} s (${b.how}); third ${s(c.marks.answer)} s (${c.how}); file kept ${b.fileKept && c.fileKept}`}`);
		}
	await cleanUp();
	const md = siteReport(records);
	writeFileSync(join(out, "report.md"), md);
	console.log(`\n${md}\nresults: ${out}`);
	return records.some((r) => r.error) ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main());

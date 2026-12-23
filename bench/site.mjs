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
// The times are of the clock of this host, from the mouse event to the frame
// that shows the answer. The browser is headless.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { findChrome, launch } from "./lib/browser.mjs";
import { hostInfo, now, sleep } from "./lib/host.mjs";
import { Line } from "./lib/line.mjs";
import { PROFILES } from "./lib/profiles.mjs";
import { median, quantile } from "./lib/stats.mjs";
import { cleanUp, dropCache, keepAway, lockFile, programVersion, remove, watch } from "./lib/system.mjs";

const PROMPT = "/[$#] ?$/";
/** The text of the terminal, without empty lines at its end. */
const SCREEN = '(document.querySelector("#term .xterm-rows")?.innerText ?? "").replace(/\\u00a0/g, " ").trimEnd()';
const QUIET_MS = 40_000;

/**
 * The page tells its parts with events what it does. This copy of the events
 * "log" and "ready" says why a machine went on or booted. It costs one test of a
 * string for each event of the page itself.
 */
const LISTEN = `{ const say = EventTarget.prototype.dispatchEvent; globalThis.siteLog = [];
EventTarget.prototype.dispatchEvent = function (e) {
	if (e.type === "log" && siteLog.length < 200) siteLog.push(Math.round(performance.now()) + " " + e.detail);
	if (e.type === "step" && e.detail === "ready") siteLog.push(Math.round(performance.now()) + " ready: " + this.how + ", " + (this.why ?? "") + ", " + Math.round(this.readyMs) + " ms");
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

async function type(page, text) {
	for (const c of text) {
		const enter = c === "\n";
		const key = enter ? { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } : { key: c, text: c };
		await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
		await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...key, text: undefined });
	}
}

let marker = 0;
/** Type one command and wait for its answer; the result has the time and the output. */
async function command(page, cmd, timeoutMs = 120_000) {
	const n = 1000 + ++marker;
	// The typed line has another text than the answer.
	await type(page, `echo; ${cmd}; echo Z$((${n}*7))Z\n`);
	const at = await until(page, `${SCREEN}.includes("Z${n * 7}Z")`, cmd, timeoutMs);
	const screen = await page.evaluate(SCREEN);
	const lines = screen.slice(0, screen.lastIndexOf(`Z${n * 7}Z`)).split("\n").map((l) => l.trimEnd());
	const typed = lines.findLastIndex((l) => l.includes(`Z$((`) || l.includes(`*7))Z`));
	return { at, output: lines.slice(typed + 1).filter(Boolean).join("\n") };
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
async function visit({ env, dataDir, url, line: options, first, work }) {
	const line = await new Line(options).open();
	const host = new URL(url).hostname;
	const site = () => line.hosts.get(host)?.down ?? 0;
	const all = () => Object.values(line.bytes()).reduce((a, b) => a + b, 0);
	const faults = [];
	let browser;
	try {
		browser = await launch({ ...env, dataDir, flags: [line.flag] });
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
			mark("button", await until(page, 'document.body.dataset.view === "front" && document.querySelector("#start").getClientRects().length', "the start button", 120_000));
			await sleep(500);
			r.bytesBeforeClick = r.bytes.button;
			t0 = await click(page, "#start");
		}
		mark("prompt", await until(page, `document.body.dataset.view === "machine" && ${PROMPT}.test(${SCREEN})`, "the prompt", 600_000));
		const answer = await command(page, "uname -srm", 300_000);
		mark("answer", answer.at);
		r.answer = answer.output;
		r.noise = await stop();
		if (!/^Linux .* aarch64$/m.test(r.answer)) throw new Error(`false answer: ${r.answer}`);
		r.usage = await browser.group.usage();
		Object.assign(r, await work({ page, line, host, t0 }));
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
		if (now() - (c?.lastAt ?? t0) > 10_000) return { allMs: c.lastAt - t0, allBytes: c.down };
	}
	return { allMs: null, allBytes: line.hosts.get(host)?.down };
}

async function round(env, url, options, number) {
	const dataDir = join(env.runDir, "site");
	await remove(dataDir);
	const one = (first, work) => visit({ env, dataDir, url, line: options, first, work });
	const kept = [`kept-${number}-a`, `kept-${number}-b`];
	const again = async (page, file) => ({
		// A shell variable is there only when the machine went on from its saved memory.
		how: (await command(page, "echo V${KEEP}V")).output.includes("VmemoryV") ? "went on" : "booted",
		fileKept: (await command(page, "cat ~/note")).output.trim() === file,
	});
	const visits = [];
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
	return visits;
}

const s = (ms) => (ms / 1000).toFixed(ms < 9950 ? 2 : 1);
const mb = (b) => (b / 1e6).toFixed(1);
const cell = (values, f) => (values.length ? `${f(median(values))} [${f(quantile(values, 0.25))}, ${f(quantile(values, 0.75))}] ${values.length}` : "-");

export function siteReport(records) {
	const lines = [...new Set(records.map((r) => r.name))];
	const [r0] = records;
	let md = `## ${r0.url}, build ${r0.site?.build}, ${r0.chrome}\n\n${r0.host.cpu}, ${r0.host.os} ${r0.host.kernel}, profile ${r0.profile}. Median [quartiles] n. Bytes are on the line, with TLS and compression.\n\n| | ${lines.join(" | ")} |\n| --- |${" --- |".repeat(lines.length)}\n`;
	const row = (title, get, f) => {
		md += `| ${title} | ${lines.map((l) => cell(records.filter((r) => r.name === l && !r.error).map(get).filter(Number.isFinite), f)).join(" | ")} |\n`;
	};
	const visit = (i) => (r) => r.visits[i];
	const [a, b, c] = [0, 1, 2].map(visit);
	row("first: page opened to button, s", (r) => a(r).marks.button, s);
	row("**first: click to prompt, s**", (r) => a(r).marks.prompt, s);
	row("**first: click to answered command, s**", (r) => a(r).marks.answer, s);
	row("bytes of the site before the click, MB", (r) => a(r).bytesBeforeClick.site, mb);
	row("**bytes of the site at the answer, MB**", (r) => a(r).bytes.answer.site, mb);
	row("bytes of the site when all is here, MB", (r) => a(r).allBytes, mb);
	row("click until all is here, s", (r) => a(r).allMs, s);
	row("memory at the answer, MiB", (r) => a(r).usage.footprint / 1.048576, mb);
	for (const [title, v] of [["second, after a quiet time", b], ["third, closed 1 s after a write", c]]) {
		row(`**${title}: page opened to answered command, s**`, (r) => v(r).marks.answer, s);
		row(`${title}: to prompt, s`, (r) => v(r).marks.prompt, s);
		row(`${title}: bytes of the site, MB`, (r) => v(r).bytes.answer.site, mb);
		md += `| ${title}: went on / booted / file kept | ${lines.map((l) => {
			const good = records.filter((r) => r.name === l && !r.error).map(v);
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
	} });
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
	if (profile.cpus) await keepAway(profile.cpus);
	const lines = o.lines.split(",").map((l) => l.split("/").map(Number)).map(([mbit, rttMs]) => ({ name: mbit ? `${mbit} Mbit/s, ${rttMs} ms` : "no limit", mbit, rttMs }));
	const records = [];
	for (let i = 0; i < Number(o.rounds); i++)
		for (const { name, ...line } of i % 2 ? lines.toReversed() : lines) {
			const lock = await lockFile(o.lock ?? process.env.BENCH_LOCK ?? join(work, "bench.lock"));
			const record = { ...common, name, line, round: i, started: new Date().toISOString() };
			try {
				// The build can change between two rounds: each record names it.
				record.site = await (await fetch(new URL("site.json", o.url))).json();
				record.visits = await round(env, o.url, line, i);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main());

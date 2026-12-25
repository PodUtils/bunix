#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// The scoreboard: what a user sees of one version of the page, in 10 minutes,
// and one line for it in a table.
//
//   node score.mjs [--url URL] [--rounds 3]       measure; writes score.json
//   node score.mjs --url NEW --against OLD        both in turns on this machine;
//                                                 exit 3 when NEW is worse
//   node score.mjs add score.json --file SCORE.md   add the line; exit 3 when a
//                                                 number is more than 10% worse
//                                                 than the version before
//   node score.mjs best score.json --file SCORE.md  how far each number is behind
//                                                 the best public version; exit
//                                                 3 when it is more than 10%
//   node score.mjs --url NEW --against OLD --memory 5
//                                                 only the memory after a first
//                                                 visit, for 5 minutes
//   node score.mjs --url NEW --against OLD --jobs 10
//                                                 only the small jobs, in 10
//                                                 later visits of each, in turns
//   node score.mjs --url NEW --against OLD --starts 12
//                                                 only the starts: 12 later visits
//                                                 and 12 after a close 1 s after a
//                                                 write, from memory and from the
//                                                 disk apart
//
// BENCH_MACHINE is a name for the machine. It stands in the line, and a line is
// compared only with one of the same machine.
//
// Both versions install the same: a Linux for text (bench/site.mjs). With
// BENCH_SETUP=recommended it is what the main button installs.
// One round is a new profile and three visits: the first one over a line of
// 20 Mbit/s and 40 ms, until all of the system is here and 120 s of rest; a
// later one with some work; and one after the browser was closed 1 s after a
// write. It says when a version got clearly worse. It is not a comparison with a verdict: that is series.mjs.
// "Worse" is more than 10% and more than `least`: what two runs of the same
// version differ by on a busy machine.
//
// Not in it yet: the systems beside Debian, desktop programs, a build with make
// (the public image has no compiler), the network of the guest.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { now, sleep } from "./lib/host.mjs";
import { PROFILES } from "./lib/profiles.mjs";
import { median, quantile } from "./lib/stats.mjs";
import { cleanUp, dropCache, guard, keepAway, lockFile, programVersion, remove } from "./lib/system.mjs";
import { findChrome } from "./lib/browser.mjs";
import { command, key, visit } from "./site.mjs";

/** better: which direction is good. A "count" must reach its full number. */
export const COLUMNS = [
	{ id: "first", title: "first visit: click to answer, s", better: "less", least: 1 },
	{ id: "firstMb", title: "MB before it", better: "less", least: 1 },
	{ id: "later", title: "later visit: page to answer, s", better: "less", least: 0.3 },
	// It goes on from the saved memory in 1.1 s or starts from the disk in 4 s: which one is luck, 1 s after a write.
	{ id: "again", title: "visit after a close 1 s after a write, s", better: "less", least: 3.2 },
	{ id: "wentOn", title: "later visits that went on", better: "count" },
	{ id: "restMib", title: "memory at rest, MiB", better: "less", least: 30 },
	{ id: "keyMs", title: "key to screen, 95%, ms", better: "less", least: 10 },
	{ id: "loop", title: "shell loop, s", better: "less", least: 0.3 },
	{ id: "python", title: "python3, s", better: "less", least: 0.3 },
	{ id: "write", title: "write 20 MB + sync, s", better: "less", least: 0.3 },
	{ id: "kept", title: "files kept", better: "count" },
	{ id: "failed", title: "failed units", better: "zero" },
];
const JOBS = {
	loop: ["i=0; while [ $i -lt 100000 ]; do i=$((i+1)); done; echo $i", "100000"],
	python: ['python3 -c "import json; print(json.dumps(sum(x * x for x in range(200000))))"', "2666646666700000"],
	write: ["dd if=/dev/zero of=big bs=1M count=20 conv=fsync 2>/dev/null && stat -c %s big; rm -f big", "20971520"],
};

/** From the key event in the page to its letter in the text of the terminal. */
async function keyDelay(page) {
	const text = "# the time of each key of this line";
	await page.evaluate(`(() => {
		const rows = document.querySelector("#term .xterm-rows");
		const k = (globalThis.keys = { times: [], want: null, t: 0 });
		addEventListener("keydown", () => { k.t = performance.now(); }, true);
		new MutationObserver(() => {
			if (!k.t || !k.want || !rows.innerText.replace(/\\u00a0/g, " ").includes(k.want)) return;
			k.times.push(performance.now() - k.t);
			k.t = 0;
		}).observe(rows, { childList: true, subtree: true, characterData: true });
	})()`);
	for (let i = 0; i < text.length; i++) {
		// A blank at the end of a line is not in the text of the screen.
		await page.evaluate(`keys.want = ${text[i] === " " ? "null" : JSON.stringify(text.slice(0, i + 1))}`);
		await key(page, text[i]);
		await sleep(80);
	}
	await key(page, "\n");
	const times = await page.evaluate("keys.times");
	if (times.length < 20) throw new Error(`key delay: only ${times.length} keys came to the screen`);
	return times;
}

/**
 * At rest. After a load the browser gives memory back for one to two minutes
 * (Edge 159, seen with --memory: 350 MiB after 30 s, 200 MiB after 120 s, for
 * the same page), so an earlier look measures the cleaning and not the page.
 */
const REST_MS = 120_000;

/** The rest of the system can still come: at rest is after that. A page that never says it gets no wait. */
async function allHere(page) {
	for (const end = now() + 300_000; await page.evaluate("document.body.dataset.offline") === "not-yet"; await sleep(1000)) if (now() > end) throw new Error("the rest of the system did not come in 5 minutes");
}

async function round(env, url, number) {
	const dataDir = join(env.runDir, "score");
	await remove(dataDir);
	const one = (first, line, work) => visit({ env, dataDir, url, line, first, work });
	const last = async (page, cmd) => (await command(page, cmd)).output.trim().split("\n").at(-1);
	const read = (page) => last(page, "cat ~/note");
	const first = await one(true, { mbit: 20, rttMs: 40 }, async ({ page }) => {
		await command(page, `KEEP=memory; echo a${number} >~/note; sync`);
		await allHere(page);
		await sleep(REST_MS);
	});
	await dropCache(dataDir);
	const later = await one(false, {}, async ({ page }) => {
		const out = { wentOn: (await command(page, "echo V${KEEP}V")).output.includes("VmemoryV"), kept: (await read(page)) === `a${number}`, jobs: {} };
		out.keys = await keyDelay(page);
		for (const [name, [cmd, answer]] of Object.entries(JOBS)) {
			const r = await command(page, cmd, 600_000);
			// A long command goes over more than one line of the screen, so only the last line is the answer.
			if (r.output.trim().split("\n").at(-1) !== answer) throw new Error(`${name}: false output ${r.output.slice(0, 200)}`);
			out.jobs[name] = (r.at - r.sent) / 1000;
		}
		out.failed = Number(await last(page, "systemctl --failed --no-legend --plain | wc -l"));
		await command(page, `echo b${number} >~/note; sync`);
		await sleep(1000);
		return out;
	});
	await dropCache(dataDir);
	const third = await one(false, {}, async ({ page }) => ({ kept: (await read(page)) === `b${number}` }));
	await remove(dataDir);
	return {
		first: first.marks.answer / 1000, firstMb: first.bytes.answer.site / 1e6, restMib: first.usageEnd.footprint / 2 ** 20,
		later: [later.marks.answer / 1000], again: [third.marks.answer / 1000], wentOn: [later.wentOn], kept: [later.kept, third.kept], keys: later.keys, ...later.jobs, failed: later.failed,
	};
}

/** The rounds to one value for each column. */
export function summary(rounds) {
	const all = (id) => rounds.flatMap((r) => r[id]);
	const count = (id) => `${all(id).filter(Boolean).length}/${all(id).length}`;
	return Object.fromEntries(COLUMNS.map(({ id }) => [id, id === "wentOn" || id === "kept" ? count(id) : id === "keyMs" ? quantile(all("keys"), 0.95) : id === "failed" ? Math.max(...all(id)) : median(all(id))]));
}

const show = (v) => (typeof v === "number" ? String(Number(v.toPrecision(3))) : v);
const DATA = /<!-- score (\{.*\}) -->/;

/**
 * What stops a publication. bench/accepted.json names the numbers that may get
 * worse, with the reason and a limit for each. It counts only against the
 * build that it names, so it ends with the next version.
 */
export function verdict(worse, other, accepted = JSON.parse(readFileSync(join(import.meta.dirname, "accepted.json"), "utf8"))) {
	if (!other) return { stop: [], known: [] };
	const stop = [], known = [];
	for (const w of worse) {
		const id = COLUMNS.find((c) => w.startsWith(`${c.title}: `))?.id, a = accepted.against === other ? accepted.numbers[id] : undefined, now = Number(/ to ([\d.]+)$/.exec(w)?.[1]);
		if (a && now <= a.atMost) known.push(`${w} (at most ${a.atMost}: ${a.why})`);
		else stop.push(w);
	}
	return { stop, known };
}

/** The memory of each kind of process after a first visit, each 30 s from the moment when all of the system is here. */
async function memory(env, url, minutes, name) {
	const dataDir = join(env.runDir, "score"), mib = (n) => Math.round(n / 2 ** 20);
	await remove(dataDir);
	await visit({ env, dataDir, url, line: { mbit: 20, rttMs: 40 }, first: true, work: async ({ page, usage }) => {
		const say = async (when) => {
			const u = await usage(), kinds = u.detail.byType ?? u.detail.types ?? {};
			console.log(`memory: ${name}: ${when}: ${mib(u.footprint)} MiB ${JSON.stringify(Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, mib(v)])))}`);
		};
		await say("the first command");
		await allHere(page);
		await say("all is here");
		for (let i = 1; i <= minutes * 2; i++) {
			await sleep(30_000);
			await say(`${i * 30} s`);
		}
		return {};
	} });
	await remove(dataDir);
}

/** The columns of the small jobs: three rounds on a machine with other work can say something false of them (score-site.mjs measures them again with --jobs). */
export const SMALL = COLUMNS.filter((c) => c.id in JOBS).map((c) => c.title);

/** Many later visits in turns, each with the small jobs three times: for a difference that three rounds cannot decide. */
async function jobs(env, urls, visits) {
	const at = (name) => join(env.runDir, `jobs-${name.replaceAll(" ", "-")}`), all = {};
	for (const [url, , name] of urls) {
		await remove(at(name));
		await visit({ env, dataDir: at(name), url, line: {}, first: true, work: async ({ page }) => { await allHere(page); await sleep(5000); return {}; } });
	}
	for (let i = 0; i < visits; i++) for (const [url, , name] of i % 2 ? urls : urls.toReversed()) {
		await visit({ env, dataDir: at(name), url, line: {}, first: false, work: async ({ page }) => {
			for (let n = 0; n < 3; n++) for (const [job, [cmd, answer]] of Object.entries(JOBS)) {
				const r = await command(page, cmd, 600_000);
				if (r.output.trim().split("\n").at(-1) !== answer) throw new Error(`${job}: false output`);
				((all[`${job}, ${["first", "second", "third"][n]}`] ??= {})[name] ??= []).push((r.at - r.sent) / 1000);
			}
			return {};
		} });
	}
	for (const [job, of] of Object.entries(all)) for (const [name, t] of Object.entries(of)) console.log(`jobs: ${job}: ${name}: median ${median(t).toFixed(3)} s, 25% ${quantile(t, 0.25).toFixed(3)}, 75% ${quantile(t, 0.75).toFixed(3)}, ${t.length} times`);
	const slower = Object.entries(all).filter(([, of]) => median(of.this) > 1.1 * median(of["the other"]) && median(of.this) - median(of["the other"]) > 0.05).map(([job]) => job);
	console.log(slower.length ? `jobs: SLOWER by more than 10%: ${slower.join("; ")}` : `jobs: no job is more than 10% slower, ${visits} visits of each in turns`);
	for (const [, , name] of urls) await remove(at(name));
	return slower.length ? 3 : 0;
}

/** Only the starts, in turns. A start from the saved memory and one from the disk are two numbers, not one with a lucky middle. */
async function starts(env, urls, visits) {
	const at = (name) => join(env.runDir, `starts-${name.replaceAll(" ", "-")}`), all = {};
	const went = async (page) => (await command(page, "echo V${KEEP}V; KEEP=memory")).output.includes("VmemoryV");
	for (const [url, , name] of urls) {
		await remove(at(name));
		await visit({ env, dataDir: at(name), url, line: {}, first: true, work: async ({ page }) => { await went(page); await allHere(page); await sleep(10_000); return {}; } });
	}
	const one = async (url, name, title, after) => {
		await dropCache(at(name));
		const v = await visit({ env, dataDir: at(name), url, line: {}, first: false, work: async ({ page }) => { const on = await went(page); await after(page); return { on }; } });
		((all[`${title}, from ${v.on ? "memory" : "the disk"}`] ??= {})[name] ??= []).push(v.marks.answer / 1000);
	};
	for (let i = 0; i < visits; i++) for (const [url, , name] of i % 2 ? urls : urls.toReversed()) {
		await one(url, name, "later", async (page) => { await sleep(5000); await command(page, `echo ${i} >~/note; sync`); await sleep(1000); });
		await one(url, name, "again", () => sleep(10_000));
	}
	for (const [title, of] of Object.entries(all)) for (const [name, t] of Object.entries(of)) console.log(`starts: ${title}: ${name}: ${t.length} times, median ${median(t).toFixed(3)} s, 25% ${quantile(t, 0.25).toFixed(3)}, 75% ${quantile(t, 0.75).toFixed(3)}`);
	for (const [, , name] of urls) await remove(at(name));
	return 0;
}

/** One line, and what is worse than in the last line of the same system. */
export function line(score, before) {
	const worse = [];
	const cells = COLUMNS.map(({ id, title, better, least = 0 }) => {
		const v = score.values[id], old = before?.values[id];
		if (better === "zero" && v > 0) worse.push(`${title}: ${v}`);
		if (better === "count") {
			const [a, b] = v.split("/").map(Number);
			// Work must never get lost. Fewer visits that went on is a step back.
			if (id === "kept" ? a < b : old && a / b < old.split("/")[0] / old.split("/")[1]) worse.push(`${title}: ${v}`);
		}
		if (better !== "less" || !(old > 0)) return show(v);
		const change = v / old - 1;
		if (change > 0.1 && v - old > least) worse.push(`${title}: ${show(old)} to ${show(v)}`);
		return `${show(v)} (${change < 0 ? "" : "+"}${(change * 100).toFixed(0)}%)`;
	});
	return { worse, text: `| ${score.date} | ${score.build} | ${score.system} | ${score.rounds} | ${cells.join(" | ")} | ${worse.length ? `**WORSE:** ${worse.join("; ")}` : before ? "ok" : "first line"} | <!-- score ${JSON.stringify({ system: score.system, build: score.build, values: score.values, ...(before && { against: { build: before.build, values: before.values } }) })} -->` };
}

export function add(score, file) {
	const cells = ["date (UTC)", "build", "system", "rounds", ...COLUMNS.map((c) => c.title), "against the version before"];
	const text = existsSync(file) ? readFileSync(file, "utf8") : `# Scoreboard\n\nOne line for each version, by \`bench/score.mjs\`; medians. In brackets: the change to the version before on the same system. More than 10% worse stops a publication.\n\n| ${cells.join(" | ")} |\n|${" --- |".repeat(cells.length)}\n`;
	// The other version on the same machine in the same run says more than an older line: machines differ in speed.
	const before = score.against ?? text.split("\n").map((l) => DATA.exec(l)?.[1]).filter(Boolean).map((j) => JSON.parse(j)).findLast((s) => s.system === score.system);
	const { worse, text: row } = line(score, before);
	// After the last line of the table: the reasons for `best` can stand below it.
	const all = text.trimEnd().split("\n"), last = all.findLastIndex((l) => DATA.test(l));
	all.splice(last < 0 ? all.length : last + 1, 0, row);
	writeFileSync(file, `${all.join("\n")}\n`);
	return worse;
}

/** The same kind of browser and system. GitHub's machines and ours are one: only changes that one machine measured are compared. */
const kind = (system) => system.split(", GitHub ")[0];

/**
 * Small losses add up: each version may lose 10% against the one before. So
 * this multiplies the changes of all public versions, and says how far the
 * new one is behind the best. A line of the file "* BUILD COLUMN: reason"
 * gives a written reason: for that column the count begins at that build.
 * "* BUILD COLUMN up to 15%: reason" lets only that build be so far behind, and
 * the count goes on from the best one: the next version has the 10% again.
 */
export function best(score, text) {
	const change = (s, id) => s.values[id] / s.against.values[id], index = new Map(), behind = [];
	const lines = text.split("\n").map((l) => DATA.exec(l)?.[1]).filter(Boolean).map((j) => JSON.parse(j)).filter((s) => kind(s.system) === kind(score.system) && s.build !== score.build);
	const from = Object.fromEntries([...text.matchAll(/^\* (\w{12}) (\w+): \S.*$/gm)].map(([, build, id]) => [id, build]));
	const upTo = Object.fromEntries([...text.matchAll(/^\* (\w{12}) (\w+) up to (\d+)%: \S.*$/gm)].filter(([, build]) => build === score.build).map(([, , id, most]) => [id, Number(most) / 100]));
	for (const s of [...lines, score]) {
		const old = s.against && index.get(s.against.build);
		if (index.size && !old) throw new Error(`the scoreboard has no line for ${s.against?.build ?? "the version before"}, which ${s.build} was measured against (${s.system})`);
		index.set(s.build, Object.fromEntries(COLUMNS.filter((c) => c.better === "less").map(({ id }) => [id, old ? old[id] * change(s, id) : 1])));
	}
	const builds = [...index.keys()];
	for (const { id, title } of COLUMNS.filter((c) => c.better === "less")) {
		const since = builds.slice(from[id] ? Math.max(0, builds.indexOf(from[id])) : 0), top = since.reduce((a, b) => (index.get(b)[id] < index.get(a)[id] ? b : a)), now = index.get(score.build)[id], by = now / index.get(top)[id] - 1;
		if (by > (upTo[id] ?? 0.1)) behind.push(`${title} (${id}): ${(by * 100).toFixed(0)}% behind ${top}`);
	}
	return behind;
}

async function main() {
	const { values: o, positionals } = parseArgs({ allowPositionals: true, options: {
		url: { type: "string", default: "https://bunix.ajam.dev/" }, against: { type: "string" }, rounds: { type: "string", default: "3" }, profile: { type: "string", default: "L4" }, chrome: { type: "string" }, lock: { type: "string" }, file: { type: "string" }, memory: { type: "string" }, jobs: { type: "string" }, starts: { type: "string" },
	} });
	if (positionals[0] === "add") {
		if (!positionals[1] || !o.file) throw new Error("usage: node score.mjs add score.json --file SCORE.md");
		const worse = add(JSON.parse(readFileSync(positionals[1], "utf8")), o.file);
		console.log(worse.length ? `WORSE:\n${worse.map((w) => `  ${w}`).join("\n")}` : "nothing is more than 10% worse");
		return worse.length ? 3 : 0;
	}
	if (positionals[0] === "best") {
		if (!positionals[1] || !o.file) throw new Error("usage: node score.mjs best score.json --file SCORE.md");
		const behind = best(JSON.parse(readFileSync(positionals[1], "utf8")), readFileSync(o.file, "utf8"));
		console.log(behind.length ? `BEHIND THE BEST:\n${behind.map((b) => `  ${b}`).join("\n")}\nMeasure against that version in turns, or write the reason into ${o.file}: * BUILD COLUMN: reason` : "nothing is more than 10% behind the best public version");
		return behind.length ? 3 : 0;
	}
	const work = process.env.BENCH_WORK;
	if (!work) throw new Error("set BENCH_WORK");
	const chrome = findChrome(o.chrome);
	const started = new Date().toISOString();
	const out = join(work, "results", `${started.replace(/[:.]/g, "-")}-score`);
	mkdirSync(out, { recursive: true });
	const profile = PROFILES[o.profile];
	await guard();
	if (profile.cpus) await keepAway(profile.cpus);
	const rounds = [], others = [];
	const t0 = now();
	const buildOf = async (url) => (await (await fetch(new URL("site.json", url))).json()).build;
	const build = await buildOf(o.url), other = o.against && await buildOf(o.against);
	try {
		if (o.jobs || o.starts) {
			return await (o.jobs ? jobs : starts)({ chrome, profile, out, runDir: join(work, "run") }, [[o.url, null, "this"], [o.against, null, "the other"]], Number(o.jobs ?? o.starts));
		}
		for (let i = 0; i < Number(o.rounds); i++) {
			// In turns, and the first one changes: a machine that gets slower harms both.
			const both = [[o.url, rounds, "this"], ...(other ? [[o.against, others, "the other"]] : [])];
			for (const [url, list, name] of i % 2 ? both : both.reverse()) {
				const lock = await lockFile(o.lock ?? process.env.BENCH_LOCK ?? join(work, "bench.lock"), { pauseMs: 10_000 });
				try {
					if (o.memory) {
						await memory({ chrome, profile, out, runDir: join(work, "run") }, url, Number(o.memory), name);
						continue;
					}
					list.push(await round({ chrome, profile, out, runDir: join(work, "run") }, url, i));
				} finally {
					await lock.release();
				}
				console.log(`round ${i + 1}, ${name}: ${JSON.stringify(summary(list.slice(-1)))}`);
			}
		}
	} finally {
		await cleanUp();
	}
	if (o.memory) return 0;
	if (await buildOf(o.url) !== build || (other && await buildOf(o.against) !== other)) throw new Error("a new version was published during the test: start again");
	const score = { date: started.slice(0, 16).replace("T", " "), build, system: `${(await programVersion(chrome)).replace(/^Microsoft |^Google /, "").replace(/(\d+)\.[\d.]+/, "$1")}, ${process.platform === "win32" ? "Windows" : "Linux"}, ${o.profile}${process.env.BENCH_MACHINE ? `, ${process.env.BENCH_MACHINE}` : ""}`, rounds: rounds.length, values: summary(rounds), raw: rounds };
	const before = other ? { build: other, system: score.system, values: summary(others) } : undefined, { text, worse } = line(score, before);
	if (before) Object.assign(score, { against: { ...before, raw: others }, worse });
	writeFileSync(join(out, "score.json"), `${JSON.stringify(score, null, 1)}\n`, { flush: true });
	if (before) for (const { id, title } of COLUMNS) console.log(`score: ${title}: ${show(before.values[id])} to ${show(score.values[id])}`);
	console.log(`${text.replace(/ <!--.*/, "")}\n${((now() - t0) / 60_000).toFixed(1)} min; results: ${out}`);
	const { stop, known } = verdict(worse, other);
	for (const k of known) console.log(`score: worse than ${other}, and accepted: ${k}`);
	if (stop.length) console.log(`score: WORSE than ${other}: ${stop.join("; ")}`);
	return stop.length ? 3 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();

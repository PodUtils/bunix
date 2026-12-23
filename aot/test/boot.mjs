#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Boot the web system with and without packs, in turns, and run the same
// commands in each: times, and a check that the outputs are the same.
//
//   boot.mjs --src DIR --bundle FILE --image FILE [--packs DIR/pack.wasm,...]
//       [--host node|chromium] [--runs N] [--variants jit,interp,DIR,...] [--jobs FILE]
//       [--append TEXT] [--record OUT] [--first] [--json FILE]
//
// Each pack is a variant with the name of its directory.
// V+aslr is the variant V with address randomisation. DIR+late starts the machine first and gives it the pack later (in Node
// after 300 ms, in Chromium when it is compiled).
// --expect CODE: the kernel must leave each pack out for this reason.
// --jobs is a file of lines `NAME<TAB>SHELL COMMAND`. --record writes the
// profile of the last machine. --first measures the first boot of a disk.
import { createHash } from "node:crypto";
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";

// The hosts are those of web/test/system, with system.patch.
const lib = process.env.SYSTEM ? `${process.env.SYSTEM}/lib` : new URL("../../test/system/lib", import.meta.url).pathname;
const { Machine } = await import(`${lib}/machine.mjs`);

const opt = { host: "node", runs: "1", mem: "512", cpus: "1" };
for (const a = process.argv.slice(2); a.length;) { const k = a.shift().replace(/^--/, ""); opt[k] = k === "first" ? true : a.shift(); }
const read = (f) => (f ? readFileSync(f, "utf8").trim() : "");
if (!Number.isSafeInteger(Number(opt.runs)) || Number(opt.runs) < 1) throw Error("--runs must be a positive integer");
const jobs = opt.jobs === undefined ? [] : readFileSync(opt.jobs, "utf8").split(/\r?\n/)
	.filter((line) => line.length).map((line) => line.split("\t"));
if (opt.jobs !== undefined && (!jobs.length || jobs.some((row) => row.length !== 2 || row.some((s) => !s.trim())) ||
	new Set(jobs.map(([name]) => name)).size !== jobs.length)) throw Error("expected unique NAME<TAB>COMMAND rows in --jobs");
for (const row of jobs) row[1] = row[1].replaceAll("\\n", "\n");
const cfg = {
	src: path.resolve(opt.src), bundle: path.resolve(opt.bundle), image: path.resolve(opt.image),
	workdir: mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "aot-boot-")),
	cmdline: read(opt.cmdline ?? opt.image.replace(/\.erofs$/, ".cmdline")), cpus: Number(opt.cpus), mem: Number(opt.mem),
	packs: (opt.packs ?? "").split(",").filter(Boolean).map((f) => path.resolve(f)),
	imageSha256: createHash("sha256").update(readFileSync(opt.image)).digest("hex"),
};
const host = await (await import(`${lib}/${opt.host}.mjs`))[`${opt.host}Host`](cfg);
const variants = (opt.variants ?? ["jit", ...cfg.packs.map((f) => path.basename(path.dirname(f)))].join(",")).split(",");
const setup = { jit: { packs: [] }, interp: { packs: [], jit: false } };
/** NAME[+late][+aslr] -> options of a machine. */
function options(v) {
	const [name, ...more] = v.split("+");
	return { ...setup[name], ...(more.includes("late") ? { late: 300 } : {}), append: [opt.append, more.includes("aslr") && "kw.aslr=1"].filter(Boolean).join(" ") };
}
cfg.packs.forEach((f, i) => { setup[path.basename(path.dirname(f))] = { packs: [i] }; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [], outs = new Map();
let bad = 0;

await host.makeDisk("bench");
if (!opt.first) {
	const m = await Machine.start(host, { disk: "bench", packs: [] });
	await m.booted();
	await m.powerOff();
}
for (let i = 0; i < Number(opt.runs); i++) for (const v of i % 2 ? [...variants].reverse() : variants) {
	if (opt.first) await host.makeDisk("bench");
	const m = await Machine.start(host, { disk: "bench", record: Boolean(opt.record), ...options(v) });
	const row = { v, run: i, load: loadavg()[0].toFixed(1), state: await m.booted(), running: m.ready_ms };
	for (let k = 0; k < 100 && (await m.port.marks()).prompt === null; k++) await sleep(100);
	Object.assign(row, await m.port.marks());
	if (row.state !== "running") { bad++; console.log((await m.console()).slice(-2000)); }
	for (const [name, cmd] of jobs) {
		const t = performance.now(), r = await m.sh("set -e\n" + cmd, { timeout: 600000 });
		row[name] = Math.round(performance.now() - t);
		if (r.code !== 0 || r.signal || r.ok === false) {
			bad++;
			console.error(`${v} ${name} failed (${r.signal || r.code})\n${r.err}`);
			continue;
		}
		const got = JSON.stringify([r.code, r.out, r.err]);
		if (!outs.has(name)) outs.set(name, got);
		else if (outs.get(name) !== got) { bad++; console.log(`DIFFERENT ${v} ${name}\n  ${outs.get(name).slice(0, 600)}\n  ${got.slice(0, 600)}`); }
		else row.same = (row.same ?? 0) + 1;
	}
	await sleep(600);
	const s = await m.port.stats();
	row.jitblocks = s.jit.compiled;
	row.packpages = `${s.packs.hits}/${s.packs.pages}`;
	row.pack = { ...s.packs, profile: undefined, errors: undefined, minsns: Math.round(s.packs.insns / 1e6) };
	if (s.packMs) row.packMs = Math.round(s.packMs);
	const codes = [...new Set(s.packs.errors.map((e) => e.code))].join(), want = options(v).packs?.length ? opt.expect ?? "" : "";
	if (codes !== want) { bad++; console.log(s.packs.errors); }
	if (options(v).packs?.length && s.packs.active !== (want ? 0 : 1)) { bad++; console.log(`${s.packs.active} packs in use`); }
	if (!want && options(v).packs?.length && !(s.packs.insns > 0)) {
		bad++;
		console.error(`${v} executed no instructions from the pack`);
	}
	if (opt.record) writeFileSync(opt.record, JSON.stringify(s.packs.profile));
	rows.push(row);
	console.log(JSON.stringify(row));
	await m.powerOff();
}
const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const keys = ["login", "prompt", "running", ...jobs.map((j) => j[0])];
console.log(`\n| | ${variants.join(" | ")} |\n| --- |${" ---: |".repeat(variants.length)}`);
for (const k of keys) console.log(`| ${k} | ${variants.map((v) => { const x = rows.filter((r) => r.v === v).map((r) => r[k]); return `${Math.round(median(x))} (${Math.min(...x)}-${Math.max(...x)})`; }).join(" | ")} |`);
console.log(`\n${host.name}, ${cfg.cpus} CPU, ${cfg.mem} MiB, ms, median (range), ${bad} faults`);
if (opt.json) writeFileSync(opt.json, `${JSON.stringify({ host: host.name, options: opt, rows }, null, 1)}\n`);
await host.close();
rmSync(cfg.workdir, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

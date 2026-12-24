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
// A&B is a machine with both packs. V+aslr is the variant V with address randomisation. DIR+late starts the machine first and gives it the pack later (in Node
// after 300 ms, in Chromium the download starts after createKernel returns).
// --pack-counts records changes in the worker samples around each job.
// The worker sends a sample every 500 ms. A short job can have no sample.
// Chromium rows include pack HTTP requests and completed response body bytes.
// --pss records Linux browser process memory in MiB after the jobs.
// --offer-manifest FILE loads its "use" packs when a marked guest page runs.
// --expect CODE: the kernel must leave each pack out for this reason.
// --other FILE is another kernel for the variant "other" (Node, without packs).
// --jobs is a file of lines `NAME<TAB>SHELL COMMAND`; each runs with
// `set -eo pipefail` and must end with 0, so that two failures are not "equal".
// Each machine gets a new copy of one disk. --record writes the
// profile of the last machine. --show prints the outputs. --cpu adds the CPU time of all threads (Node). --first measures the first boot of a disk.
import { createHash } from "node:crypto";
import { mkdtempSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import path from "node:path";
const lib = process.env.SYSTEM ? `${process.env.SYSTEM}/lib` : new URL("./host", import.meta.url).pathname;
const { Machine } = await import(`${lib}/machine.mjs`);

const opt = { host: "node", runs: "1", mem: "512", cpus: "1" };
for (const a = process.argv.slice(2); a.length;) { const k = a.shift().replace(/^--/, ""); opt[k] = ["first", "show", "cpu", "pss", "pack-counts"].includes(k) ? true : a.shift(); }
if (opt.pss && (opt.host !== "chromium" || process.platform !== "linux")) throw Error("--pss needs Chromium on Linux");
const read = (f) => (f ? readFileSync(f, "utf8").trim() : "");
if (!Number.isSafeInteger(Number(opt.runs)) || Number(opt.runs) < 1) throw Error("--runs must be a positive integer");
const jobs = opt.jobs === undefined ? [] : readFileSync(opt.jobs, "utf8").split(/\r?\n/)
	.filter((line) => line.length).map((line) => line.split("\t"));
if (opt.jobs !== undefined && (!jobs.length || jobs.some((row) => row.length !== 2 || row.some((s) => !s.trim())) ||
	new Set(jobs.map(([name]) => name)).size !== jobs.length)) throw Error("expected unique NAME<TAB>COMMAND rows in --jobs");
for (const row of jobs) row[1] = row[1].replaceAll("\\n", "\n");
const beside = (ext) => opt.image.replace(/\.erofs$/, ext); // podos: IMAGE.json has the command line
const cfg = {
	src: path.resolve(opt.src), bundle: path.resolve(opt.bundle), image: path.resolve(opt.image),
	workdir: mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "aot-boot-")),
	cmdline: opt.cmdline ? read(opt.cmdline) : existsSync(beside(".json")) ? JSON.parse(read(beside(".json"))).cmdline : read(beside(".cmdline")), cpus: Number(opt.cpus), mem: Number(opt.mem),
	packages: opt.packages && path.resolve(opt.packages),
	packs: (opt.packs ?? "").split(",").filter(Boolean).map((f) => path.resolve(f)),
	imageSha256: createHash("sha256").update(readFileSync(opt.image)).digest("hex"),
};
// A release manifest and the check can use different links to the same pack.
cfg.offers = {};
if (opt["offer-manifest"]) {
	const manifest = opt["offer-manifest"];
	const paths = cfg.packs.map((file) => realpathSync(file));
	for (const p of JSON.parse(readFileSync(manifest, "utf8")).packs.filter((p) => p.load === "use")) {
		const i = paths.indexOf(realpathSync(path.resolve(path.dirname(manifest), p.file)));
		if (i < 0 || cfg.offers[i] || !p.abi || !p.marks?.length) throw Error("unmatched or incomplete pack offer");
		cfg.offers[i] = { abi: p.abi, marks: p.marks, url: `/pack${i}.wasm` };
	}
	if (!Object.keys(cfg.offers).length) throw Error("no offered pack in manifest");
}
const host = await (await import(`${lib}/${opt.host}.mjs`))[`${opt.host}Host`](cfg);
const variants = (opt.variants ?? ["jit", ...cfg.packs.map((f) => path.basename(path.dirname(f)))].join(",")).split(",");
const setup = { jit: { packs: [] }, interp: { packs: [], jit: false } };
if (opt.other) setup.other = { packs: [], bundle: path.resolve(opt.other) };
/** NAME[+late][+aslr] -> options of a machine. */
function options(v) {
	const [names, ...more] = v.split("+"), all = names.split("&").map((n) => setup[n]);
	return { ...all[0], packs: all.flatMap((x) => x.packs), ...(more.includes("late") ? { late: 300 } : {}), append: [opt.append, more.includes("aslr") && "kw.aslr=1"].filter(Boolean).join(" ") };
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
	await host.makeDisk("trial", opt.first ? undefined : "bench");
	const user = () => process.cpuUsage().user / 1000, u0 = user();
	const selected = options(v);
	const packRequests = host.stats?.packRequests, packBytes = host.stats?.packBytes;
	const offers = selected.packs.filter((i) => cfg.offers[i]).map((i) => cfg.offers[i]);
	const packs = selected.packs.filter((i) => !cfg.offers[i]);
	const m = await Machine.start(host, { disk: "trial", packages: Boolean(opt.packages), record: Boolean(opt.record), ...selected, packs, offers });
	const row = { v, run: i, at: new Date().toISOString().slice(0, 19), load: loadavg()[0].toFixed(1), state: await m.booted(), running: m.ready_ms };
	for (let k = 0; k < 100 && (await m.port.marks()).prompt === null; k++) await sleep(100);
	Object.assign(row, await m.port.marks());
	if (opt.cpu) row["cpu running"] = Math.round(user() - u0);
	if (row.state !== "running") { bad++; console.log((await m.console()).slice(-2000)); }
	for (const [name, cmd] of jobs) {
		const before = opt["pack-counts"] && (await m.port.stats()).packs;
		const u = user(), t = performance.now();
		// Compare both output streams before the shell helper trims them.
		const r = await m.port.exec("bash", ["-c", `set -eo pipefail\n${cmd}`], { user: "root", timeout: 1800000 });
		if (r.code !== 0 || r.signal) { bad++; console.log(`FAILED ${v} ${name}: exit ${r.code ?? r.signal}\n${r.err.slice(-600)}`); }
		row[name] = Math.round(performance.now() - t);
		if (opt.cpu) row[`cpu ${name}`] = Math.round(user() - u);
		if (before) {
			const after = (await m.port.stats()).packs;
			(row.packCounts ??= {})[name] = { insns: after.insns - before.insns, entries: after.entries - before.entries };
		}
		const got = JSON.stringify([r.code, r.out, r.err]);
		if (opt.show) console.log(`${name}: ${got.slice(0, 1500)}`);
		if (!outs.has(name)) outs.set(name, got);
		else if (outs.get(name) !== got) { bad++; console.log(`DIFFERENT ${v} ${name}\n  ${outs.get(name).slice(0, 600)}\n  ${got.slice(0, 600)}`); }
		else row.same = (row.same ?? 0) + 1;
	}
	await sleep(600);
	if (opt.pss) row.pssMiB = host.pss();
	const s = await m.port.stats();
	row.jitblocks = s.jit.compiled;
	row.jit = s.jit;
	row.packpages = `${s.packs.hits}/${s.packs.pages}`;
	row.pack = { ...s.packs, profile: undefined, errors: undefined, minsns: Math.round(s.packs.insns / 1e6) };
	if (Number.isFinite(s.packMs)) row.packMs = Math.round(s.packMs);
	if (packRequests !== undefined) {
		row.packRequests = host.stats.packRequests - packRequests;
		row.packBytes = host.stats.packBytes - packBytes;
		if (!selected.packs.length && row.packRequests) { bad++; console.log(`${v}: the control requested a pack`); }
	}
	const codes = [...new Set(s.packs.errors.map((e) => e.code))].join(), want = selected.packs.length ? opt.expect ?? "" : "";
	for (const offer of offers) {
		if (!want && !s.packs.loads.some((load) => new URL(load.url).pathname === offer.url && Number.isFinite(load.ms))) {
			bad++;
			console.log(`${v}: the guest did not load ${offer.url}`);
		}
	}
	if (codes !== want) { bad++; console.log(s.packs.errors); }
	if (s.packs.active !== (want ? 0 : selected.packs.length)) { bad++; console.log(`${s.packs.active} packs in use`); }
	// A pack that is there but never ran proves nothing.
	if (!selected.packs.length && s.packs.insns > 0) { bad++; console.log(`${v}: a pack ran in the unpacked control`); }
	if (!want && selected.packs.length && !(s.packs.insns > 0)) { bad++; console.log(`${v}: the pack did not run`); }
	if (opt.record) writeFileSync(opt.record, JSON.stringify(s.packs.profile));
	rows.push(row);
	console.log(JSON.stringify(row));
	await m.powerOff();
}
const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const keys = ["login", "prompt", "running", ...jobs.map((j) => j[0]), ...(opt.cpu ? ["cpu running", ...jobs.map((j) => `cpu ${j[0]}`)] : [])];
console.log(`\n| | ${variants.join(" | ")} |\n| --- |${" ---: |".repeat(variants.length)}`);
if (opt.pss) keys.push("pssMiB");
for (const k of keys) {
	const cells = variants.map((v) => {
		const group = rows.filter((r) => r.v === v);
		const values = group.map((r) => r[k]).filter(Number.isFinite);
		if (!values.length) return "not measured";
		const count = values.length === group.length ? "" : ` [${values.length}/${group.length}]`;
		return `${Math.round(median(values))} (${Math.min(...values)}-${Math.max(...values)})${count}`;
	});
	console.log(`| ${k} | ${cells.join(" | ")} |`);
}
console.log(`\n${host.name}, ${cfg.cpus} CPU, ${cfg.mem} MiB, times in ms, median (range), ${bad} faults`);
if (opt.json) writeFileSync(opt.json, `${JSON.stringify({ host: host.name, options: opt, rows }, null, 1)}\n`);
await host.close();
rmSync(cfg.workdir, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

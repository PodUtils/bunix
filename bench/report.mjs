#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Make the Markdown report from the JSON files of one or more sessions:
//
//   node report.mjs DIR... [--base TARGET] [--noise FILE] [--native DIR] [--steal-max PERCENT]
//
// The first target is the base of the ratios. --noise names a file that
// selftest.mjs wrote (noise.json): the largest difference of A against A for
// each check. A difference below it is not reported as a difference.
// --native names a session with the target native-debianwork, for the ratios of
// the set "work" on a host that has no native Linux.
// --steal-max applies another limit to the samples than the session did.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isWork, workTable } from "./lib/work-report.mjs";
import { LEAST_ROUNDS, compare, detectable, difference, geomean, median, quantile, summary } from "./lib/stats.mjs";

/** The rows of the one mean of the short set. A mean without one of them is not given. */
const SPEED = ["shell-loop", "sort", "sha256sum", "gzip", "fs-walk", "storm", "coremark", "sqlite", "python-first"];

export function load(dirs) {
	return dirs.flatMap((d) => readdirSync(d).filter((f) => /^\d+-.*\.json$/.test(f)).sort().map((f) => JSON.parse(readFileSync(join(d, f), "utf8"))));
}

const num = (v) => {
	if (v === Infinity) return "more than 1";
	if (!Number.isFinite(v)) return "-";
	const a = Math.abs(v);
	return a >= 1000 ? v.toFixed(0) : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
};
const range = (values) => `${num(Math.min(...values))} to ${num(Math.max(...values))}`;
const row = (cells) => `| ${cells.join(" | ")} |\n`;
const head = (cells) => row(cells) + row(cells.map(() => "---"));
const short = (h) => (h ? h.slice(0, 12) : "-");

/**
 * Samples by check and target. False, discarded and unreadable samples are
 * counted, not used. rounds: the good values by session and round.
 */
export function collect(records, wanted = () => true) {
	const checks = new Map();
	for (const r of records)
		for (const s of r.samples.filter((x) => wanted(x.id))) {
			if (!checks.has(s.id)) checks.set(s.id, { unit: s.unit, by: {} });
			const t = (checks.get(s.id).by[r.target.name] ??= { values: [], rounds: new Map(), lost: [], discarded: 0, failed: 0 });
			if (s.failed || !Number.isFinite(s.value)) t.failed++;
			else if (s.discarded) {
				t.discarded++;
				t.lost.push(s.value);
			} else {
				t.values.push(s.value);
				t.rounds.set(`${r.session}/${r.round}`, s.value);
			}
		}
	return checks;
}

/** The values of two targets in the rounds that have a good sample of both. */
export function pairs(a, b) {
	const both = [...(a?.rounds.keys() ?? [])].filter((k) => b?.rounds.has(k));
	return [both.map((k) => a.rounds.get(k)), both.map((k) => b.rounds.get(k)), both];
}

export const ratioText = (r) => (Number.isNaN(r.ratio) ? r.verdict : r.n < LEAST_ROUNDS ? `${num(r.ratio)} (${r.n} rounds: too few for a claim)` : `${num(r.ratio)} [${num(r.low)}, ${num(r.high)}] ${r.verdict}`);

/** The mean ratio of a fixed list of rows: one mean for each round, then the interval of the rounds. */
function meanOf(checks, ids, base, t, title) {
	if (!ids.some((id) => checks.get(id)?.by[t] && checks.get(id)?.by[base])) return "";
	const all = ids.map((id) => pairs(checks.get(id)?.by[base], checks.get(id)?.by[t]));
	const missing = ids.filter((_, i) => !all[i][0].length);
	if (missing.length) return `\nNo mean of ${title}: no pairs of ${missing.join(", ")}.\n`;
	const rounds = all[0][2].filter((k) => all.every((p) => p[2].includes(k)));
	if (!rounds.length) return `\nNo mean of ${title}: no round has all its rows.\n`;
	const means = rounds.map((k) => geomean(all.map(([a, b, keys]) => b[keys.indexOf(k)] / a[keys.indexOf(k)])));
	return `\n**Mean of ${title}, ${t} / ${base}: ${ratioText(compare(means.map(() => 1), means))}** (geometric mean of ${ids.length} rows in each of ${rounds.length} rounds: ${ids.join(", ")}).\n`;
}

function table(records, targets, base, noise) {
	const others = targets.filter((t) => t !== base);
	let md = head(["check", "unit", ...targets.map((t) => `${t}: median [quartiles] n`), ...others.map((t) => `${t} / ${base} [95% interval]`), "smallest difference shown"]);
	const checks = collect(records, (id) => !isWork(id));
	let compared = 0;
	for (const [id, c] of checks) {
		const cells = [id, c.unit];
		for (const t of targets) {
			const x = c.by[t];
			if (!x?.values.length) {
				cells.push(x ? `none good (${x.failed} false, ${x.discarded} discarded)` : "-");
				continue;
			}
			const s = summary(x.values);
			const lost = [x.discarded && `${x.discarded} discarded; median with them ${num(median([...x.values, ...x.lost]))}`, x.failed && `${x.failed} FALSE`].filter(Boolean).join(", ");
			cells.push(`${num(s.median)} [${num(s.q1)}, ${num(s.q3)}] ${s.n}${lost ? ` (${lost})` : ""}`);
		}
		const least = [];
		for (const t of others) {
			const [a, b] = pairs(c.by[base], c.by[t]);
			// A ratio of memory above a blank browser says nothing, but the difference does.
			if (a.length && /^MiB/.test(c.unit)) {
				const d = difference(a, b);
				const sign = (v) => `${v < 0 ? "-" : "+"}${num(Math.abs(v))}`;
				cells.push(`${sign(d.mid)} MiB ${d.n < LEAST_ROUNDS ? `(${d.n} rounds)` : `[${sign(d.low)}, ${sign(d.high)}]`}`);
				continue;
			}
			if (!a.length || !(Math.min(...a, ...b) > 0) || /MiB|%/.test(c.unit)) {
				cells.push("-");
				continue;
			}
			const level = { noise: noise[id] ?? noise.default };
			const r = compare(a, b, level);
			cells.push(ratioText(r));
			if (r.n < LEAST_ROUNDS) continue;
			compared++;
			least.push(detectable(a, b, level));
		}
		const most = Math.max(...least);
		cells.push(!least.length ? "-" : most > 1 ? "above 100%" : `${(most * 100).toFixed(0)}%`);
		md += row(cells);
	}
	for (const t of others) md += meanOf(checks, SPEED, base, t, "the short set");
	if (compared > 1) md += `\n${compared} comparisons. With no real difference at all, about ${num(compared * 0.05)} of them would have an interval without 1 by chance; the noise limit removes a part of these.\n`;
	return md;
}

function memoryTable(records, targets) {
	let md = "";
	let windows = "";
	for (const t of targets) {
		const mine = records.filter((r) => r.target.name === t);
		const at = (id, f) => mine.flatMap((r) => r.samples).filter((s) => s.id === id && !s.failed && !s.discarded).map(f).filter(Number.isFinite);
		const mib = (v) => (v.length ? num(median(v) / 1048576) : "-");
		const whole = mine.filter((r) => r.end && !r.error && r.checks.length > 3);
		if (!at("memory-prompt", (s) => s.footprint).length) continue;
		const group = whole.map((r) => r.end.detail.group ?? {});
		if (at("memory-prompt", (s) => s.commit).length) {
			windows += row([t, mib(at("memory-prompt", (s) => s.blank)), mib(at("memory-prompt", (s) => s.footprint)), mib(at("memory-used", (s) => s.footprint)),
				mib(at("memory-prompt", (s) => s.blankCommit)), mib(at("memory-prompt", (s) => s.commit)), mib(at("memory-used", (s) => s.commit)), mib(whole.map((r) => r.end.peak))]);
			continue;
		}
		md += row([t, mib(at("memory-prompt", (s) => s.blank)), mib(at("memory-prompt", (s) => s.footprint)), mib(at("memory-used", (s) => s.footprint)),
			mib(whole.map((r) => r.end.peak)), mib(group.map((g) => g.swapPeak ?? NaN).filter(Number.isFinite)),
			group.length ? String(Math.max(...group.map((g) => g.events?.oom_kill ?? 0))) : "-"]);
	}
	if (windows) return `\n**Memory of all processes, MiB (medians).** Private working set (in RAM), then private commit. Where the profile limits the commit, a request that was refused counts in the highest commit.\n\n${head(["target", "blank browser", "at the prompt", "after the checks", "commit: blank", "commit: prompt", "commit: after the checks", "commit: highest"])}${windows}`;
	return md && `\n**Memory of all processes, MiB (medians).** Anonymous and shared memory (PSS) with the swapped pages, without pages of files. The peak is that of the control group, with its page cache.\n\n${head(["target", "blank browser", "at the prompt", "after the checks", "peak of the group", "peak of its swap", "OOM kills (most)"])}${md}`;
}

export function report(records, { base, noise = { default: 0.05 }, natives } = {}) {
	if (!records.length) return "No results.\n";
	const seen = new Set();
	for (const r of records) {
		const run = `${r.session} ${r.target.name} ${r.order}`;
		if (seen.has(run)) throw new Error(`the run ${run} is there two times`);
		seen.add(run);
	}
	let md = "";
	const kinds = new Map();
	for (const r of records) {
		const key = [r.profile, r.host.cpu, r.host.kernel, r.chrome ?? "no browser"].join(", ");
		if (!kinds.has(key)) kinds.set(key, []);
		kinds.get(key).push(r);
	}
	// Results of two hosts, profiles or browsers never share a table.
	for (const [key, rs] of kinds) {
		const targets = [...new Set(rs.map((r) => r.target.name))];
		const first = base && targets.includes(base) ? base : targets[0];
		const ordered = [first, ...targets.filter((t) => t !== first)];
		const noises = rs.flatMap((r) => r.samples).map((s) => s.noise).filter(Boolean);
		md += `## ${key}\n\n${rs[0].limits.title}. Sessions: ${[...new Set(rs.map((r) => r.session))].join(", ")}. Runs: ${rs.length}. `;
		md += `Harness ${[...new Set(rs.map((r) => `${short(r.harness.commit)}${r.harness.dirty ? " with local changes" : ""} (sources ${short(r.harness.sources)})`))].join(", ")}. `;
		const load = rs.flatMap((r) => [r.loadBefore[0], r.loadAfter[0]]).filter((v) => v !== null);
		if (load.length) md += `Load of the host: ${range(load)}. `;
		if (noises.length) md += `CPUs used by other programs: median ${num(median(noises.map((n) => n.foreignCpus ?? 0)))}, most ${num(Math.max(...noises.map((n) => n.foreignCpus ?? 0)))}. `;
		const steal = noises.map((n) => n.steal).filter((v) => v !== null && v !== undefined);
		if (noises.length && !steal.length) md += "Steal time: this host cannot measure it, so no sample was discarded for it. ";
		if (steal.length) md += `Steal time: median ${num(100 * median(steal))}%, highest ${num(100 * Math.max(...steal))}%, limit ${rs[0].stealMax}%. `;
		const spin = noises.flatMap((n) => n.spinUs ?? []);
		if (spin.length) md += `Fixed loop on the measured CPUs: median ${num(median(spin) / 1000)} ms, quartiles ${num(quantile(spin, 0.25) / 1000)} to ${num(quantile(spin, 0.75) / 1000)}, highest ${num(Math.max(...spin) / 1000)}. `;
		if (rs.some((r) => r.quiet === false)) md += "**NOISY: the host did not become quiet before this session.** ";
		md += "\n\n";
		for (const t of ordered) {
			const r = rs.find((x) => x.target.name === t);
			// One name for two builds would mix their numbers.
			if (new Set(rs.filter((x) => x.target.name === t).map((x) => JSON.stringify(x.target.ids))).size > 1) throw new Error(`${t} is not the same build in all runs: make one report for each build`);
			const ids = Object.entries(r.target.ids).map(([k, v]) => `${k} ${short(v)}`).join(", ");
			const boot = rs.find((x) => x.target.name === t && x.boot?.memoryMiB)?.boot;
			md += `- ${t}: ${ids}${boot ? `; ${boot.cpus} CPUs, ${boot.memoryMiB} MiB of guest memory` : ""}\n`;
		}
		const flags = rs.find((r) => r.browser)?.browser.flags;
		if (flags) md += `- Chromium flags: \`${flags.join(" ")}\`\n`;
		const nativeWork = (natives ?? rs).filter((r) => r.target.system === "native" && r.samples.some((s) => isWork(s.id)));
		md += `\n${table(rs, ordered, first, noise)}${memoryTable(rs, ordered)}${workTable(rs, ordered, nativeWork, { collect, pairs, ratioText, meanOf })}`;
		const bad = rs.filter((r) => r.error);
		for (const r of bad) md += `\n**Failed run**, ${r.target.name}, round ${r.round + 1}: ${r.error.split("\n")[0]}\n`;
		for (const r of rs) for (const s of r.samples.filter((x) => x.failed)) md += `\n**False output**, ${r.target.name}, ${s.id}: ${s.failed.split("\n")[0]}\n`;
		md += "\n";
	}
	md += `"same" means that no difference was shown. It does not mean that the two are equal. "Smallest difference shown" is the change that ${"`compare`"} finds in 80% of trials with this scatter and this number of rounds. A ratio compares runs of the same round (Hodges-Lehmann, exact signed-rank interval); "higher" and "lower" need a complete interval outside the noise limit.\n`;
	return md;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { values, positionals } = parseArgs({ allowPositionals: true, options: { base: { type: "string" }, noise: { type: "string" }, native: { type: "string" }, "steal-max": { type: "string" } } });
	if (!positionals.length) {
		console.error("usage: node report.mjs DIR... [--base TARGET] [--noise FILE] [--native DIR] [--steal-max PERCENT]");
		process.exit(64);
	}
	const noise = values.noise ? { default: 0.05, ...JSON.parse(readFileSync(values.noise, "utf8")) } : undefined;
	const records = load(positionals);
	if (values["steal-max"])
		for (const r of records) {
			r.stealMax = Number(values["steal-max"]);
			for (const s of r.samples) s.discarded = (s.noise?.steal ?? 0) * 100 > r.stealMax && "steal";
		}
	process.stdout.write(report(records, { base: values.base, ...(values.native ? { natives: load([values.native]) } : {}), ...(noise ? { noise } : {}) }));
}

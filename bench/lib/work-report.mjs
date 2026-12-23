// SPDX-License-Identifier: 0BSD
// The tables of the sets "work" and "unseen": one line for each job, with a
// plain verdict by the limits of checks/limits.mjs, and the comparison of the
// targets. The other table of report.mjs has no line for these samples.
import { LIMITS, UNSEEN, verdict } from "../checks/limits.mjs";
import { compare, median, quantile } from "./stats.mjs";

export const isWork = (id) => /^(work|unseen)-/.test(id);
const num = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const TURNS = ["first", "later"];

/** The verdict by the limits. With quartiles on two sides of a limit it names both. */
function word(job, v) {
	const [low, mid, high] = [0.25, 0.5, 0.75].map((q) => verdict(job, quantile(v, q)));
	const other = [low, high].find((w) => w !== mid);
	return `${mid}${other ? ` (some runs: ${other})` : ""}${v.length < 5 ? `, only ${v.length} runs` : ""}`;
}

/** natives: records of native-debianwork, from this session or another one. */
export function workTable(records, targets, natives, { collect, pairs, ratioText, meanOf }) {
	const checks = collect(records, isWork);
	if (!checks.size) return "";
	const native = collect(natives, isWork);
	const host = (r) => `${r.host.cpu}, ${r.host.os} ${r.host.kernel}`;
	const other = natives.length && host(natives[0]) !== host(records[0]);
	const jobs = (set, list) => Object.entries(list).filter(([job]) => checks.has(`${set}-${job}-first`));
	let md = "";
	for (const t of jobs("work", LIMITS).length ? targets : []) {
		md += `\n**Real work, ${t}.** Median [quartiles] n. "First" is the first time in a new boot, with cold files; the browser has its compiled code from an earlier visit. "Later" is the second time.`;
		if (natives.length) md += ` The ratio is to native Linux${other ? ` on **another host** (${host(natives[0])}), so it is only a rough value` : " on this host"}; there, make uses all CPUs of the profile.`;
		md += "\n\n| job | unit | first | later | first / native | later / native | verdict: first | verdict: later | limits: good, usable |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";
		for (const [job, l] of jobs("work", LIMITS)) {
			const cells = [l.title, l.unit ?? "s"];
			const turns = TURNS.map((turn) => ({ mine: checks.get(`work-${job}-${turn}`)?.by[t], native: Object.values(native.get(`work-${job}-${turn}`)?.by ?? {})[0]?.values ?? [] }));
			for (const { mine: m } of turns) {
				const lost = [m?.failed && `**${m.failed} FAILED**`, m?.discarded && `${m.discarded} discarded`].filter(Boolean).join(", ");
				cells.push([m?.values.length ? `${num(median(m.values))} [${num(quantile(m.values, 0.25))}, ${num(quantile(m.values, 0.75))}] ${m.values.length}` : "", lost].filter(Boolean).join("; ") || "-");
			}
			for (const { mine: m, native: n } of turns) cells.push(m?.values.length && n.length ? num(median(m.values) / median(n)) : "-");
			for (const { mine: m } of turns) cells.push(m?.failed ? "fails" : m?.values.length ? word(job, m.values) : "-");
			cells.push(`${l.good}, ${l.usable}`);
			md += `| ${cells.join(" | ")} |\n`;
		}
	}
	const [base, ...others] = targets;
	const sets = [["work", LIMITS, "Real work"], ["unseen", UNSEEN, "Jobs that no pack was made from"]];
	// A session of one target has nothing to compare, but its times must not get lost.
	if (!others.length && jobs("unseen", UNSEEN).length) {
		md += `\n**Jobs that no pack was made from, ${base}.** Seconds, median [quartiles] n.\n\n| job | first | later |\n| --- | --- | --- |\n`;
		const cell = (x) => [x?.values.length ? `${num(median(x.values))} [${num(quantile(x.values, 0.25))}, ${num(quantile(x.values, 0.75))}] ${x.values.length}` : "", x?.failed && `**${x.failed} FAILED**`].filter(Boolean).join("; ") || "-";
		for (const [job, l] of jobs("unseen", UNSEEN)) md += `| ${l.title} | ${TURNS.map((turn) => cell(checks.get(`unseen-${job}-${turn}`)?.by[base])).join(" | ")} |\n`;
	}
	for (const [set, list, title] of sets)
		for (const t of others) {
			const rows = jobs(set, list);
			if (!rows.length) continue;
			md += `\n**${title}: ${t} against ${base}.** Seconds (ms for a key), median of each; ratio below 1: ${t} is faster.\n\n| job | turn | ${base} | ${t} | ratio [95% interval] |\n| --- | --- | --- | --- | --- |\n`;
			for (const [job, l] of rows)
				for (const turn of TURNS) {
					const by = checks.get(`${set}-${job}-${turn}`)?.by ?? {};
					const [a, b] = pairs(by[base], by[t]);
					const cell = (x) => (x?.values.length ? `${num(median(x.values))}${x.failed ? `, **${x.failed} FAILED**` : ""}` : x ? "none good" : "-");
					md += `| ${l.title} | ${turn} | ${cell(by[base])} | ${cell(by[t])} | ${a.length ? ratioText(compare(a, b)) : "-"} |\n`;
				}
			// A mean of a part of the jobs could be a choice of the good ones.
			if (rows.length === Object.keys(list).length) md += meanOf(checks, rows.flatMap(([job]) => TURNS.map((turn) => `${set}-${job}-${turn}`)), base, t, title.toLowerCase());
		}
	return md;
}

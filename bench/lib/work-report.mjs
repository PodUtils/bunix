// SPDX-License-Identifier: 0BSD
// The table of the set "work": one line for each job, with a plain verdict by
// the limits of checks/limits.mjs. The other table of report.mjs has no line
// for these samples.
import { LIMITS, verdict } from "../checks/limits.mjs";
import { median, quantile } from "./stats.mjs";

export const isWork = (id) => id.startsWith("work-");
const num = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));

/** natives: records of native-debianwork, from this session or another one. */
export function workTable(records, targets, natives) {
	const pick = (rs, name, id) => {
		const all = rs.filter((r) => !name || r.target.name === name).flatMap((r) => r.samples).filter((s) => s.id === id);
		return { values: all.filter((s) => !s.failed && !s.discarded).map((s) => s.value), failed: all.filter((s) => s.failed).length, discarded: all.filter((s) => s.discarded).length };
	};
	if (!records.some((r) => r.samples.some((s) => isWork(s.id)))) return "";
	const host = (r) => `${r.host.cpu}, ${r.host.os} ${r.host.kernel}`;
	const other = natives.length && host(natives[0]) !== host(records[0]);
	let md = "";
	for (const t of targets) {
		md += `\n**Real work, ${t}.** Median [quartiles] n. "First" is the first time in a new boot, "later" the second time.`;
		if (natives.length) md += ` The ratio is to native Linux${other ? ` on **another host** (${host(natives[0])}), so it is only a rough value` : " in the same session"}.`;
		md += "\n\n| job | unit | first | later | first / native | later / native | verdict: first | verdict: later | limits: good, usable |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n";
		for (const [job, l] of Object.entries(LIMITS)) {
			const cells = [l.title, l.unit ?? "s"];
			const turns = ["first", "later"].map((turn) => ({ mine: pick(records, t, `work-${job}-${turn}`), native: pick(natives, null, `work-${job}-${turn}`).values }));
			for (const { mine: m } of turns) {
				const lost = [m.failed && `**${m.failed} FAILED**`, m.discarded && `${m.discarded} discarded`].filter(Boolean).join(", ");
				cells.push([m.values.length ? `${num(median(m.values))} [${num(quantile(m.values, 0.25))}, ${num(quantile(m.values, 0.75))}] ${m.values.length}` : "", lost].filter(Boolean).join("; ") || "-");
			}
			for (const { mine: m, native } of turns) cells.push(m.values.length && native.length ? num(median(m.values) / median(native)) : "-");
			for (const { mine: m } of turns) cells.push(m.failed ? "fails" : m.values.length ? verdict(job, median(m.values)) : "-");
			cells.push(`${l.good}, ${l.usable}`);
			md += `| ${cells.join(" | ")} |\n`;
		}
	}
	return md;
}

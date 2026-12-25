// SPDX-License-Identifier: 0BSD
// Two sites in turns, one close of each: what else the machine does meets both.
//   node app/test/review/pairs.mjs NEW_SITE OLD_SITE PAIRS MODE MB_PER_SECOND DELAYS_MS     (MODE and the rest: drive-run.mjs)
// The order changes with each pair. Exit codes: 0 all closes were made and no file was lost, 1 not, 64 usage.
import { spawnSync } from "node:child_process";
import { cpus, loadavg } from "node:os";
import { join, resolve } from "node:path";

const [a, b, n, mode, rate, times] = process.argv.slice(2);
if (!times) {
	console.error("usage: pairs.mjs NEW_SITE OLD_SITE PAIRS MODE MB_PER_SECOND DELAYS_MS");
	process.exit(64);
}
const sites = { new: resolve(a), old: resolve(b) }, delays = times.split(","), sum = { new: [], old: [] };
let bad = 0;
for (let i = 0; i < Number(n); i++) for (const who of i % 2 ? ["old", "new"] : ["new", "old"]) {
	const load = loadavg()[0].toFixed(1), delay = delays[i % delays.length];
	const r = spawnSync(process.execPath, [join(import.meta.dirname, "drive-run.mjs"), mode, rate, delay], { encoding: "utf8", maxBuffer: 1 << 28, timeout: 600_000, env: { ...process.env, OUT: sites[who], LABEL: `pair-${mode}-${i}-${who}-${process.pid}` } });
	const row = /^RETURN (.*)$/m.exec(r.stdout ?? ""), x = row && JSON.parse(row[1]), good = r.status === 0 && x?.file;
	if (!good) {
		bad++;
		console.log(`PAIR ${i + 1} ${who}: NOT DONE (exit ${r.status}), load ${load}: ${(r.stderr || r.stdout || "").trim().split("\n").slice(-6).join(" | ").slice(0, 900)}`);
		continue;
	}
	sum[who].push(x);
	console.log(`PAIR ${i + 1} ${who} ${x.site ?? x.build}: ${delay} ms, load ${load}: ${x.back} ${x.why ?? ""}, ${x.asked ? "asked" : "no question"}, state ${x.state}, the start took ${x.startMs} ms, files good${/^FSCK/m.test(r.stdout) ? " (e2fsck too)" : ""}`);
}
for (const who of ["new", "old"]) {
	const l = sum[who], cold = l.filter((x) => x.back !== "resumed");
	console.log(`PAIRS ${mode} ${rate} MB/s, ${who} ${l[0]?.build ?? ""}: lost ${cold.length} of ${l.length}, without a question ${cold.filter((x) => !x.asked).length}; ${cpus().length} CPUs`);
}
process.exit(bad ? 1 : 0);

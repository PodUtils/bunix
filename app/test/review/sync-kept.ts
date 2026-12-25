// SPDX-License-Identifier: 0BSD
// Is a line there after a kill, if its `sync` had returned? A program writes a line with its number and the time, calls sync, and only then says the line on the screen. The browser is killed at
// moments around the return, the wait of the first writes and the first save. Every line that the page has seen must be in the file.   ROUNDS=40 node test/review/sync-kept.ts lines
import { main } from "../case.ts";
import { PROMPT, sleep, visit } from "../site.ts";
const V = process.env.VERSION ?? "?", MOMENTS = [0, 150, 400, 800, 1300, 1900, 2600, 3100, 3600, 4500];
const START = `systemd-run -q --collect --unit=numbers sh -c 'n=$(tail -n 1 /home/user/numbers 2>/dev/null | cut -d. -f1); while :; do n=$((n+1)); l=$n.$(date +%s%N); echo $l >>/home/user/numbers; sync; echo "S$l" >/dev/hvc0; sleep 0.05; done'`;
await main({ lines: { async run(x) {
	let t = await x.first(); await t.waitRunning(); await t.waitText(PROMPT); await t.must(START); await t.waitText(/S5\.\d+/);
	let seenAll = 0, missing = 0, cold = 0, silent = 0; const rounds = Number(process.env.ROUNDS ?? 40);
	await t.p.evaluate("bunix.session.sleep()"); await t.p.close(); t = await x.tab(); await t.mayStartAnew("a program writes all the time");
	for (let i = 0; i < rounds; i++) {
		const m = MOMENTS[i % MOMENTS.length]!; await sleep(m);
		// Nothing is typed: a key would end the wait of the first writes. The lines of this visit are those that came since the return.
		const seen = [...new Set((await t.text()).match(/S\d+\.\d{15,}(?=\n)/g) ?? [])].map((l) => l.slice(1)).slice(-40);
		x.b.kill("browser"); await x.b.gone(); await x.b.close().catch(() => {}); await x.browser();
		t = await visit(x.b, x.s); const r = await t.mayStartAnew("a program writes all the time");
		const there = new Set((await t.must("tail -n 400 /home/user/numbers")).split("\n")), gone = seen.filter((l) => !there.has(l));
		// The numbers must have no gap either.
		const gaps = Number(await t.must("cut -d. -f1 /home/user/numbers | awk 'NR>1 && $1!=p+1 {n++} {p=$1} END {print n+0}'"));
		seenAll += seen.length; missing += gone.length; cold += Number(r.how !== "resumed"); silent += Number(!seen.length);
		console.log(`LINES ${V} round ${i}, killed ${m} ms after the return: ${r.how} ${r.why?.code ?? ""}; ${seen.length} lines seen with their sync done, last ${seen.at(-1) ?? "-"}; missing ${gone.length}${gone.length ? ` ${gone.join(" ")}` : ""}; gaps ${gaps}; ${await t.must("wc -l </home/user/numbers")} lines`);
		if (r.how !== "resumed") { await t.waitText(PROMPT); await t.must(START); await t.waitText(/S\d+\.\d+/); }
		// The next round begins with a return.
		await t.p.evaluate("bunix.session.sleep()"); await t.p.close(); t = await x.tab(); await t.mayStartAnew("a program writes all the time");
	}
	console.log(`LINES ${V}: ${rounds} kills, ${cold} starts from the disk, ${seenAll} lines seen with their sync done, MISSING ${missing}; rounds without a seen line ${silent}`);
} } });

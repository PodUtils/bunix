// SPDX-License-Identifier: 0BSD
// What a first visit loads, and how long it takes from the click to the
// first answered command, on lines of different speed. The server sends what
// most hosts send: scripts and wasm with brotli, all else as it is.
//   node test/sizes.ts [ROUNDS] [MBIT/RTT_MS...]      (default: 1 0/0 20/40)

import { Chrome, profile, PROMPT, Tab, TestSite } from "./site.ts";

const [rounds = "1", ...rest] = process.argv.slice(2), lines = (rest.length ? rest : ["0/0", "20/40"]).map((l) => l.split("/").map(Number) as [number, number]);
const mb = (n: number) => (n / 1e6).toFixed(1), mid = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

interface Visit {
	prompt: number;
	answer: number;
	sent: Record<string, number>;
	all: number;
	how: string | null;
}

async function visit(mbit: number, rtt: number): Promise<Visit> {
	const s = await new TestSite({ brotli: true, rtt, ...(mbit ? { rate: mbit * 125_000 } : {}) }).start(), b = await Chrome.launch(profile("sizes"));
	try {
		const t = await Tab.open(b, s);
		await t.waitView("setup", 300_000);
		const { parts } = s.release, t0 = Date.now();
		await t.p.evaluate("void bunix.first()");
		const r = await t.waitRunning(600_000);
		await t.waitText(PROMPT, 600_000);
		const prompt = Date.now() - t0;
		await t.type("uname -srm; echo a$((6*7))");
		await t.waitText(/\na42\n/, 600_000);
		const answer = Date.now() - t0, sent: Record<string, number> = { page: 0 };
		for (const [p, n] of s.sent) {
			const role = parts[/^\/c\/([0-9a-f]{64})\//.exec(p)?.[1] ?? ""]?.role ?? "page";
			sent[role] = (sent[role] ?? 0) + n;
		}
		return { prompt, answer, sent, all: s.bytes, how: r.how };
	} finally {
		await b.close();
		await s.stop();
	}
}

for (const [mbit, rtt] of lines) {
	const all: Visit[] = [];
	for (let i = 0; i < Number(rounds); i++) all.push(await visit(mbit, rtt));
	const v = all[0]!;
	console.log(`${mbit ? `${mbit} Mbit/s, ${rtt} ms` : "no limit"}: ${v.how}, prompt ${(mid(all.map((x) => x.prompt)) / 1000).toFixed(1)} s, first answer ${(mid(all.map((x) => x.answer)) / 1000).toFixed(1)} s, `
		+ `${mb(mid(all.map((x) => x.all)))} MB: ${Object.entries(v.sent).map(([k, n]) => `${k} ${mb(n)}`).join(", ")}`);
}

// SPDX-License-Identifier: 0BSD
// What a user of a system waits for, and what it costs: from the start of the
// golden machine (with no setup) to the first answered command, with no limit and on a line of 20 Mbit/s and 40 ms;
// a later visit; the memory of the guest at the prompt.
//
//   node app/test/visits.ts [ROUNDS]      OUT: the site of one system
import { rmSync } from "node:fs";
import { Chrome, profile, sleep, Tab, TestSite } from "./site.ts";

/** The prompt of any shell. */
const PROMPT = /[$#%] ?$/;
const rounds = Number(process.argv[2] ?? 3), median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]!;
const LINES = { "no limit": {}, "20 Mbit/s, 40 ms": { rate: 20e6 / 8, rtt: 40 } };

/** Type a command and wait for its answer: the machine is of use now. */
async function answer(t: Tab, from: number): Promise<number> {
	await t.waitText(PROMPT, 240_000);
	await t.type("echo r-$((40 + 2)) $(id -un)");
	await t.waitText(/r-42 user/, 60_000);
	return Date.now() - from;
}

for (const [name, line] of Object.entries(LINES)) {
	const first: number[] = [], bytes: number[] = [], later: number[] = [], how = new Set<string>();
	let memory = "";
	for (let i = 0; i < rounds; i++) {
		const s = await new TestSite({ ...line, brotli: true }).start(), dir = profile(`visits-${process.pid}`);
		let b = await Chrome.launch(dir);
		try {
			let t = await Tab.open(b, s, `globalThis.bunixTest = { session: { background: false } }`);
			await t.waitView("setup", 120_000);
			let t0 = Date.now();
			await t.p.evaluate("void bunix.first()");
			await t.waitRunning(300_000);
			first.push(await answer(t, t0));
			bytes.push(s.bytes);
			how.add(`first ${(await t.report()).how}`);
			memory = await t.must("free -m | awk '/^Mem/ { print $3 \" of \" $2 \" MiB used, \" $6 \" MiB cache\" }'");
			// The machine is saved by itself when nobody types.
			await sleep(12_000);
			await b.close();
			b = await Chrome.launch(dir);
			t0 = Date.now();
			t = await Tab.open(b, s);
			await t.waitRunning(300_000);
			later.push(await answer(t, t0));
			how.add(`later ${(await t.report()).how}`);
		} finally {
			await b.close();
			await s.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	}
	console.log(`${name}: start to the first answer ${(median(first) / 1000).toFixed(1)} s (${first.map((x) => (x / 1000).toFixed(1)).join(" ")}), ${(median(bytes) / 1e6).toFixed(1)} MB; later visit ${(median(later) / 1000).toFixed(1)} s (${later.map((x) => (x / 1000).toFixed(1)).join(" ")}); ${memory}; ${[...how].join(", ")}`);
}
process.exit(0);

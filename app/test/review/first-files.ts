// SPDX-License-Identifier: 0BSD
// Which files of the image does a first visit have in memory at the prompt and 4 s later? As make-golden asks, with the script build/cached.sh of the image, and which programs did the page start?
//   CACHED=<cached.sh> LIST=<file> node test/review/first-files.ts list
import { readFileSync, writeFileSync } from "node:fs";
import { main } from "../case.ts";
import { sleep, Tab } from "../site.ts";
await main({ list: { async run(x) {
	const id = process.env.SYSTEM ?? "debian";
	const t = await Tab.open(x.b, x.s, `globalThis.bunixTest = ${JSON.stringify({ session: { background: false, auto: false } })};
		{ const P = Worker; globalThis.execs = []; globalThis.Worker = class extends P { postMessage(m, ...a) { if (m?.t === "call" && m.op === "exec") execs.push(Math.round(performance.now()) + " " + JSON.stringify([m.arg?.file, ...(m.arg?.args ?? [])]).slice(0, 300)); return super.postMessage(m, ...a); } }; }`);
	await t.waitView("setup"); const ids = await t.p.evaluate("Object.keys(bunix.content?.release?.systems ?? {}).concat(document.title)"); console.log("SYSTEMS", JSON.stringify(ids));
	await t.p.evaluate(`void bunix.first(${JSON.stringify(id)})`); const r = await t.waitRunning(300_000); await t.waitText(/[$#%] ?$/, 300_000); const at = await t.p.evaluate("Math.round(performance.now())");
	await sleep(4000);
	const bytes = [...x.s.sent].filter(([p]) => p.startsWith("/c/")).reduce((n, [, b]) => n + b, 0);
	const execs = await t.p.evaluate("execs") as string[], list = await t.must(readFileSync(process.env.CACHED!, "utf8"), "root", 600_000);
	writeFileSync(process.env.LIST!, list); console.log(`FIRST ${process.env.VERSION} ${r.how}: prompt at ${at} ms, ${(bytes / 1e6).toFixed(1)} MB of /c/; execs of the page until 4 s after:\n${execs.join("\n")}\nfiles ${new Set(list.split("\n").map((l) => l.split(" ")[0])).size}`);
} } });

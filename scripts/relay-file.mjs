#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Make relay.json, the file that gives a page its way out: the hosts of the
// relay and a fresh token. The relay makes a token for anybody, but a page of
// another site cannot read that answer. The form is `RelayFile` of the part
// net/.
//
//   node scripts/relay-file.mjs OUT [HOST...]      (default: the public relay)
//
// The first host makes the token. The token lives 72 hours at most and is in
// OUT only: it is never printed. Exit codes: 0 done, 1 no good token, 64 usage.

import { writeFileSync } from "node:fs";

const [out, ...named] = process.argv.slice(2);
if (!out) {
	console.error("usage: relay-file.mjs OUT [HOST...]");
	process.exit(64);
}
const hosts = named.length ? named : ["tcp.ssh.relay.ajam.dev"], HOUR = 3_600_000;

async function mint() {
	const r = await fetch(`https://${hosts[0]}/v1/mint`, { method: "POST", body: "{}", signal: AbortSignal.timeout(20_000) });
	if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { wait: Number(r.headers.get("retry-after")) || 0 });
	const { token, expires, scope } = await r.json();
	if (!/^ephm1\.\d+\.forward\.[0-9a-f]{64}$/.test(token) || scope !== "forward") throw new Error("the answer has no token of the forward road");
	if (!(expires > Date.now() + 48 * HOUR)) throw new Error("the token ends in less than 48 hours");
	return { token, expires };
}

for (let n = 1; ; n++) {
	try {
		const t = await mint();
		writeFileSync(out, `${JSON.stringify({ hosts, ...t })}\n`);
		console.log(`relay-file: ${hosts.length} host(s), the token ends in ${((t.expires - Date.now()) / HOUR).toFixed(0)} hours`);
		break;
	} catch (e) {
		console.error(`relay-file: try ${n}: ${e.message}`);
		if (n === 4) process.exit(1);
		await new Promise((r) => setTimeout(r, Math.min(120, Math.max(10 * n, e.wait ?? 0)) * 1000));
	}
}

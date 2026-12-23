#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Write the file with the relays of the site and a fresh token (net/,
// RelayFile). A page cannot get a token itself, because the relay does not
// let it read the answer. So a schedule of the site runs this well before the
// token ends, and config.json names the file: { "relayFile": "relay.json" }.
//
//   node app/relay-file.ts FILE [RELAY]
//
// RELAY is a relay of PodUtils. Default: https://tcp.ssh.relay.ajam.dev

import { renameSync, writeFileSync } from "node:fs";
import type { RelayFile } from "../net/src/tokens.ts";

interface Pool {
	pool?: { host: string; kind?: string; rank: number }[];
}
/** Hosts beside the first one, for the time when it does not answer. */
const MORE = 3;

export async function relayFile(relay = "https://tcp.ssh.relay.ajam.dev"): Promise<RelayFile> {
	const ask = async <T>(path: string, init?: RequestInit): Promise<T> => {
		const r = await fetch(new URL(path, relay), { ...init, signal: AbortSignal.timeout(20_000) });
		if (!r.ok) throw new Error(`${relay}${path}: HTTP ${r.status}`);
		return await r.json() as T;
	};
	const [{ token, expires }, { pool = [] }] = await Promise.all([ask<{ token: string; expires: number }>("/v1/mint", { method: "POST", body: "{}" }), ask<Pool>("/relays.json").catch((): Pool => ({}))]);
	const own = new URL(relay).host, more = pool.filter((p) => p.kind === "cloudflare" && p.host !== own).sort((a, b) => a.rank - b.rank).map((p) => p.host);
	// The relay gives seconds or milliseconds since the epoch.
	return { hosts: [own, ...more.slice(0, MORE)], token, expires: expires < 1e12 ? expires * 1000 : expires };
}

if (process.argv[1] === import.meta.filename) {
	const [file, relay] = process.argv.slice(2);
	if (!file) {
		console.error("usage: relay-file.ts FILE [RELAY]");
		process.exit(64);
	}
	const f = await relayFile(relay);
	writeFileSync(`${file}.new`, `${JSON.stringify(f)}\n`);
	renameSync(`${file}.new`, file);
	console.log(`relay-file: ${f.hosts.length} hosts, the token ends ${new Date(f.expires).toISOString()}`);
}

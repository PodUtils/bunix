#!/usr/bin/env node
// SPDX-License-Identifier: 0BSD
// Is a new site as good for its users as the one that is up? The checks
// before a deployment (compare.yml, scripts/publish-site.sh):
//
//   node scripts/compare-site.mjs later NEW_DIR [URL] [--rounds 5]
//        copies the site at URL (default: https://bunix.ajam.dev/) into
//        .work/live. In turns on both: a new user works, waits, and closes the
//        browser; then the time of the next visit from the address to an
//        answered command. Exit 1 when the new site goes on from the saved
//        memory less often, is more than 10 percent and 0.3 s slower in the
//        median, or loses a file. The machine of a new site must also stand
//        still after a minute of quiet, and each next visit must go on from
//        the saved memory (the lead of the project, 2026-12-23).
//   node scripts/compare-site.mjs copies NEW_DIR [--count 20]
//        starts COUNT new machines. Each must run with no failed unit and
//        have a machine id of its own. Setup closes the new machine and opens
//        it again, so it comes from its save then ("resumed").
//   node scripts/compare-site.mjs silent NEW_DIR [URL] [--rounds 3]
//        in turns on both: all content is on the disk of the user, and at the
//        next visit the host takes each request for content and never answers.
//        Exit 1 when the new site is slower to an answered command, by the
//        same measure as "later", or does not start.
//   node scripts/compare-site.mjs speed NEW_DIR [URL] [--rounds 3] [--mbit 20] [--rtt 40]
//        the first visit on a slow line, for information: the time from the
//        click to the first answered command, and the bytes. It never fails
//        because of its numbers.
//
// CHROME names the browser. It needs playwright-core. The line is one queue
// for all answers, and each answer waits one round trip. Scripts and wasm go
// with brotli, as the public host sends them. Not in the model: TLS, HTTP/2,
// and lost packets. Both sites have the same conditions.
// Exit codes: 0 good, 1 not good, 2 the check could not run, 64 usage.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { browser, drop, mirror, newProfile, prompt, root, serve, sleep, TEXT, type, user } from "./site-user.mjs";

const { values: v, positionals: [what, newDir, url = "https://bunix.ajam.dev/"] } = parseArgs({ allowPositionals: true, options: {
	rounds: { type: "string" }, mbit: { type: "string", default: "20" }, rtt: { type: "string", default: "40" }, count: { type: "string", default: "20" },
} });
if (!["later", "silent", "speed", "copies"].includes(what) || !newDir || !existsSync(join(newDir, "site.json"))) {
	console.error("usage: compare-site.mjs later|silent NEW_DIR [URL] [--rounds N] | copies NEW_DIR [--count N] | speed NEW_DIR [URL] [--rounds N] [--mbit N] [--rtt MS]");
	process.exit(64);
}
const median = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)];

/** Run `one` on both sites in turns. */
async function inTurns(rounds, mbit, rtt, one) {
	const live = join(root, ".work/live"), sites = { live: { dir: live, runs: [] }, new: { dir: resolve(newDir), runs: [] } };
	console.log(`compare-site: copying ${url}`);
	await mirror(url, live);
	for (let i = 0; i < rounds; i++) for (const name of i % 2 ? ["new", "live"] : ["live", "new"]) {
		const server = await serve(sites[name].dir, mbit * 125, rtt);
		try {
			const r = await one(server, i);
			sites[name].runs.push(r);
			console.log(`compare-site: round ${i + 1}, ${name}: ${JSON.stringify(r)}`);
		} finally {
			server.stop();
		}
	}
	return [sites.live.runs, sites.new.runs];
}

async function speed() {
	const mbit = Number(v.mbit), rtt = Number(v.rtt);
	const runs = await inTurns(Number(v.rounds ?? 3), mbit, rtt, (server) => user(server, async (p, t0, b0) => {
		await type(p, "uname -m; echo Z$((7*6))Z", "/aarch64\\s+Z42Z/");
		return { s: Number(((performance.now() - t0) / 1000).toFixed(1)), mb: Number(((server.count.bytes - b0) / 1e6).toFixed(1)) };
	}));
	const [live, fresh] = runs.map((r) => `${median(r.map((x) => x.s))} s and ${median(r.map((x) => x.mb))} MB`);
	console.log(`compare-site: first visit at ${mbit} Mbit/s, ${rtt} ms, click to the first answered command: live ${live}, new ${fresh}`);
	return true;
}

/** The time that the machine must be quiet before the page saves it, and some more. */
const QUIET_MS = 60_000;

async function later() {
	const [live, fresh] = await inTurns(Number(v.rounds ?? 5), 0, 0, async (server, i) => {
		const profile = newProfile();
		let still = null;
		try {
			await user(server, async (p) => {
				await type(p, `KEEP=memory; echo kept-$((${i} + 100)) >~/note; sync; echo Z$((7*6))Z`, "/Z42Z/");
				await sleep(QUIET_MS);
				still = await p.evaluate("bunix.session?.machine?.state ?? null");
			}, profile, true);
			return await browser(server, profile, async (p, t0) => {
				await prompt(p);
				await type(p, "echo V${KEEP}V; cat ~/note; echo Y$((7*6))Y", "/Y42Y/");
				const s = Number(((performance.now() - t0) / 1000).toFixed(2)), text = await p.evaluate(TEXT);
				return { s, how: await p.evaluate("bunix.session?.how + (bunix.session?.why ? `: ${typeof bunix.session.why === 'string' ? bunix.session.why : JSON.stringify(bunix.session.why)}` : '')"), still, wentOn: /VmemoryV/.test(text), kept: text.includes(`kept-${i + 100}`) };
			});
		} finally {
			drop(profile);
		}
	});
	const s = (r) => median(r.map((x) => x.s)), on = (r) => r.filter((x) => x.wentOn).length, kept = (r) => r.filter((x) => x.kept).length;
	console.log(`compare-site: next visit, address to an answered command: live ${s(live)} s (went on ${on(live)} of ${live.length}, file kept ${kept(live)}), new ${s(fresh)} s (went on ${on(fresh)} of ${fresh.length}, file kept ${kept(fresh)})`);
	const parked = fresh.filter((x) => x.still === "parked").length;
	console.log(`compare-site: next visit of the new site: ${parked} of ${fresh.length} machines stood still after ${QUIET_MS / 1000} s, ${on(fresh)} of ${fresh.length} went on from the saved memory`);
	return kept(fresh) === fresh.length && parked === fresh.length && on(fresh) === fresh.length && !(s(fresh) > s(live) * 1.1 && s(fresh) > s(live) + 0.3);
}

async function silent() {
	const [live, fresh] = await inTurns(Number(v.rounds ?? 3), 0, 0, async (server, i) => {
		const profile = newProfile();
		try {
			await user(server, async (p) => {
				await type(p, `echo kept-$((${i} + 100)) >~/note; sync; echo Z$((7*6))Z`, "/Z42Z/");
				await sleep(QUIET_MS);
			}, profile, true);
			server.silent(/^\/(r\/)?c\/[0-9a-f]{64}\//);
			return await browser(server, profile, async (p, t0) => {
				await prompt(p);
				await type(p, "cat ~/note; echo Y$((7*6))Y", "/Y42Y/");
				return { s: Number(((performance.now() - t0) / 1000).toFixed(2)), how: await p.evaluate("bunix.session?.how === 'resumed' ? 'resumed' : `${bunix.session?.how}: ${bunix.session?.why?.code} ${bunix.session?.why?.detail}`"), kept: (await p.evaluate(TEXT)).includes(`kept-${i + 100}`) };
			}).catch((e) => ({ s: 999, how: e.message.split("\n")[0].slice(0, 160), kept: false }));
		} finally {
			drop(profile);
		}
	});
	const s = (r) => median(r.map((x) => x.s)), kept = (r) => r.filter((x) => x.kept).length, anew = fresh.filter((x) => x.how !== "resumed");
	for (const x of anew) console.log(`compare-site: next visit with a silent host: Linux did not go on from its saved memory: ${x.how}`);
	console.log(`compare-site: next visit with a silent host, address to an answered command: live ${s(live)} s (file kept ${kept(live)} of ${live.length}), new ${s(fresh)} s (file kept ${kept(fresh)} of ${fresh.length})`);
	return !anew.length && kept(fresh) >= kept(live) && !(s(fresh) > s(live) * 1.1 && s(fresh) > s(live) + 0.3);
}

async function copies() {
	const server = await serve(resolve(newDir), 0, 0), ids = new Set();
	let bad = 0;
	try {
		for (let i = 1; i <= Number(v.count); i++) {
			const r = await user(server, (p) => p.evaluate(async () => {
				const m = globalThis.bunix.session.machine;
				await m.ready;
				const x = await m.exec({ file: "/bin/bash", args: ["-c", "systemctl is-system-running --wait; systemctl --failed --no-legend --plain; cat /etc/machine-id"], user: "root", timeout: 120_000 });
				return { how: globalThis.bunix.session.how, setup: !!document.getElementById("setup"), out: x.stdout.trim().split("\n") };
			}));
			const id = r.out.at(-1), good = r.out[0] === "running" && r.out.length === 2 && /^[0-9a-f]{32}$/.test(id) && !ids.has(id) && r.how === (r.setup ? "resumed" : "source");
			ids.add(id);
			if (!good) bad++;
			if (!good || i % 5 === 0) console.log(`compare-site: copy ${i}: ${good ? "good" : `NOT GOOD: ${r.how}: ${r.out.join(" | ")}`}`);
		}
	} finally {
		server.stop();
	}
	console.log(`compare-site: ${v.count} new machines, ${bad} not good`);
	return !bad;
}

try {
	process.exit(await ({ later, silent, speed, copies })[what]() ? 0 : 1);
} catch (e) {
	console.error(`compare-site: ${e.stack}`);
	process.exit(2);
}

// SPDX-License-Identifier: 0BSD
// The bench of the ways out, in headless Chromium. README.md has the use.
//   node bench/run.ts CASE [upstream|wisp|tailscale|forward]

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { browser, processes } from "./browser.ts";
import type { Bench, Way } from "./page.ts";

declare const bench: Bench;

const env = process.env, [, , what = "", kind = "wisp"] = process.argv;
const host = env.HOST ?? "127.0.0.1", target = Number(env.TARGET ?? 18200), relay = Number(env.WISP ?? 18300), mib = Number(env.MIB ?? 100);
// The guest reaches the host's loopback at the address of its gateway.
const seen = host === "127.0.0.1" ? "10.0.2.2" : host;
const hosts = path.join(path.dirname(fileURLToPath(import.meta.url)), "hosts.ts");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const within = <T>(ms: number, run: Promise<T>) => Promise.race([run, sleep(ms).then(() => `no answer in ${ms / 1000} s`)]);
const round = (n: number) => Math.round(n * 10) / 10;

const servers: ChildProcess[] = [];
function far(...args: (string | number)[]): ChildProcess {
	const [command, ...rest] = [...(env.FAR?.split(" ") ?? []), process.execPath, hosts, ...args.map(String)];
	const child = spawn(command!, rest, { stdio: ["pipe", "ignore", "inherit"] });
	servers.push(child);
	return child;
}
/** End a server that this run started, with what is below the command in front of it. */
function stop(child: ChildProcess): void {
	for (const p of processes(child.pid!).reverse()) {
		try {
			process.kill(p.pid, "SIGKILL");
		} catch { /* It ended, or it is sudo's and ends with its child. */ }
	}
}

far("target", target);
const server = env.SERVER ?? "wisp";
let wispServer = far(server, relay);
await sleep(1000);
const pool = ["tcp.ssh.relay.ajam.dev", ...(env.HOSTS?.split(",").filter(Boolean) ?? [])];
/** For `failover`: the hosts of each way of the page go through a pipe of their own. */
const pipes = what === "failover" ? [0, 1].map((n) => far("pipe", target + 20 + n, pool[0]!)) : [];
const rules = pool.map((h, i) => `MAP ${h} 127.0.0.1:${target + 20 + (i % 2)}`).join(",");
const b = await browser(env.DISTROS ?? ".", env.LOG === "1", pipes.length ? [`--host-resolver-rules=${rules}`] : []);
/** The live relay and a token of it, as the file of a site carries them. */
async function live(at: string): Promise<Way["relay"]> {
	const minted = await (await fetch(`${at}/v1/mint`, { method: "POST", body: "{}" })).json() as { token: string; expires: number };
	return { hosts: pool, ...minted };
}
const way: Way = {
	...(kind === "forward" && { relay: await live(env.RELAY ?? "https://tcp.ssh.relay.ajam.dev") }),
	kind: kind as Way["kind"], url: `ws://${host}:${relay}/`,
	...(env.LANES && { lanes: Number(env.LANES) }), ...(env.TAILSCALE && { tailscale: JSON.parse(env.TAILSCALE) }),
};
await b.page.evaluate((w) => bench.way(w), way);
const boot = () => b.page.evaluate((o) => bench.boot(o), { distro: `/distros/${env.DISTRO ?? "alpine"}.erofs`, memoryMiB: Number(env.GUEST_MIB ?? 256) });
const sh = (line: string) => b.page.evaluate((l) => bench.sh(l), line);
const result: Record<string, unknown> = { case: what, kind, server };

/** The CPU seconds of `run` for each GiB, by process. */
async function cost<T>(gib: number, run: () => Promise<T>): Promise<T> {
	const relayCpu = () => processes(wispServer.pid!).reduce((n, p) => n + p.cpu, 0);
	const before = b.cpu(), relayBefore = relayCpu(), out = await run(), after = b.cpu();
	const per = Object.entries(after).map(([k, v]) => [k, round((v - (before[k] ?? 0)) / gib)] as const).filter(([, v]) => v > 0);
	result.cpuPerGiB = { ...Object.fromEntries(per), browser: round(per.reduce((n, [, v]) => n + v, 0)), relay: round((relayCpu() - relayBefore) / gib) };
	return out;
}

const cases: Record<string, () => Promise<void>> = {
	/** One reader of about 100 KB/s, and the memory over time. */
	async memory() {
		await boot();
		void sh(`wget -qO- http://${seen}:${target}/bytes/8000000000 | while dd bs=10240 count=1 of=/dev/null 2>/dev/null; do sleep 0.1; done`).catch(() => {});
		const rows: unknown[] = [];
		for (let s = 0; s <= Number(env.SECS ?? 20); s += 4) {
			const m = await b.memory(), w = await b.page.evaluate(() => bench.waiting());
			rows.push([s, m.heapMiB, m.buffersMiB, round((w.stack + w.held) / 2 ** 20), m.rendererMiB, m.networkMiB]);
			await sleep(4000);
		}
		result.columns = "s, heap, buffers, waiting in the page, renderer, network process (MiB)";
		result.rows = rows;
	},
	/** A download into the guest with its SHA-256, and then three that only count the time: the sum costs the guest more than the network. */
	async download() {
		const bytes = mib * 2 ** 20, runs: number[] = [], url = `http://${seen}:${target}/bytes/${bytes}`;
		await boot();
		if (env.MTU) await sh(`ip link set eth0 mtu ${env.MTU}`);
		result.mtu = Number(await sh("cat /sys/class/net/eth0/mtu"));
		const good = await sh(`yes 0123456789abcdef | tr -d '\\n' | head -c ${bytes} | sha256sum`), sum = await sh(`wget -qO- ${url} | sha256sum`);
		result.sha256 = sum === good ? "correct" : `WRONG: ${sum}`;
		await cost(3 * mib / 1024, async () => {
			for (let i = 0; i < 3; i++) {
				const start = performance.now(), out = await sh(`wget -qO /dev/null ${url} && echo ok`);
				if (out !== "ok") throw new Error(out);
				runs.push(round(bytes / (performance.now() - start) / 1000));
			}
		});
		result.MBps = runs;
	},
	/** The ways of WAYS (a JSON list) in turn, with one guest: the machine's other load is the same for all. */
	async compare() {
		await boot();
		const ways = (JSON.parse(env.WAYS ?? '[{"kind":"upstream"},{"kind":"wisp"}]') as Partial<Way>[]).map((w) => ({ w, MBps: [] as number[], cpu: [] as number[] }));
		const rounds = Number(env.ROUNDS ?? 7), url = `http://${seen}:${target}/bytes/${mib * 2 ** 20}`;
		for (let turn = -1; turn < rounds; turn++) {
			for (let i = 0; i < ways.length; i++) {
				const row = ways[(i + turn + ways.length) % ways.length]!;
				await b.page.evaluate((w) => bench.way(w), { ...way, ...row.w });
				await sh(`ip link set eth0 mtu ${row.w.mtu ?? 1500}`);
				const cpu = Object.values(b.cpu()).reduce((n, v) => n + v, 0), start = performance.now(), out = await sh(`wget -qO /dev/null ${url} && echo ok`);
				if (out !== "ok") throw new Error(out);
				if (turn < 0) continue; // The first round warms up.
				row.MBps.push(round(mib * 1.048576 / (performance.now() - start) * 1000));
				row.cpu.push(round((Object.values(b.cpu()).reduce((n, v) => n + v, 0) - cpu) / (mib / 1024)));
			}
		}
		const mid = (l: number[]) => [...l].sort((x, y) => x - y)[l.length >> 1];
		result.rows = ways.map((r) => ({ way: r.w, MBps: mid(r.MBps), cpuPerGiB: mid(r.cpu), all: r.MBps, allCpu: r.cpu }));
	},
	/** A reader that sleeps 6 s in front of the bytes, and then takes them all. */
	async slow() {
		const bytes = mib * 2 ** 20, late = (then: string) => sh(`wget -qO- http://${seen}:${target}/bytes/${bytes} | (sleep 6; ${then})`);
		await boot();
		const good = await sh(`yes 0123456789abcdef | tr -d '\n' | head -c ${bytes} | sha256sum`), sum = late("sha256sum");
		await sleep(5000);
		result.asleep = await b.memory();
		result.sha256 = await sum === good ? "correct" : `WRONG: ${await sum}`;
	},
	/** The transport alone, with no guest. */
	async raw() {
		await sleep(3000); // The start of the browser costs CPU time too.
		result.download = await cost(mib / 1024, () => b.page.evaluate(([h, p, n]) => bench.download(h, p, n), [host, target, mib * 2 ** 20] as const));
	},
	async latency() {
		result.firstByteMs = await b.page.evaluate(([h, p]) => bench.latency(h, p, 30), [host, target + 1] as const);
		// The gap gives a transport the time to have the next socket ready.
		result.firstByteWithGapMs = await b.page.evaluate(([h, p]) => bench.latency(h, p, 15, 400), [host, target + 1] as const);
	},
	async many() {
		result.cold = await b.page.evaluate(([h, p]) => bench.many(h, p, 200, 65536), [host, target] as const);
		result.warm = await b.page.evaluate(([h, p]) => bench.many(h, p, 200, 65536), [host, target] as const);
	},
	/** Readers that stopped, each in front of 100 MB, and then one more download. */
	async stalled() {
		result.readers = Number(env.READERS ?? 200);
		await b.page.evaluate(([h, p, n]) => bench.stall(h, p, n, 1e8), [host, target, Number(env.READERS ?? 200)] as const);
		await sleep(8000);
		result.memory = await b.memory();
		result.relayMiB = Math.round(processes(wispServer.pid!).reduce((n, p) => n + p.rssMiB, 0));
		result.stats = await b.page.evaluate(() => bench.stats());
		result.other = await within(30_000, b.page.evaluate(([h, p]) => bench.download(h, p, 1e7), [host, target] as const));
	},
	/** What the guest sees at the edges: the end of one side, a refused port, UDP. */
	async edges() {
		await boot();
		result.halfClose = await within(10_000, sh(`echo hi | nc ${seen} ${target + 2}`));
		result.refused = await within(10_000, sh(`wget -T 5 -qO- http://${seen}:${target + 9}/`));
		result.udp = await within(10_000, sh(`echo hi | nc -u -w 2 ${seen} ${target + 3}; echo "exit $?"`));
	},
	/** Each line of the file SCRIPT in the guest, with its time and the memory of the page after it. */
	async script() {
		await boot();
		for (const line of readFileSync(env.SCRIPT ?? "", "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#"))) {
			const cpu = b.cpu(), start = performance.now(), out = await within(Number(env.WAIT ?? 300) * 1000, sh(line)), m = await b.memory();
			const used = Object.entries(b.cpu()).reduce((n, [k, v]) => n + v - (cpu[k] ?? 0), 0);
			console.log(`$ ${line}\n${out.slice(-1500)}\n  [${round((performance.now() - start) / 1000)} s, CPU ${round(used)} s, buffers ${m.buffersMiB} MiB, renderer ${m.rendererMiB} MiB]`);
		}
	},
	/** One small request after the other, while the pipe of each way in turn stops, goes on, and dies. */
	async failover() {
		await boot();
		await sh("curl -s -o /dev/null http://deb.debian.org/debian/README");
		const rows: { at: number; ms: number; code: string }[] = [], start = performance.now(), at = () => Math.round((performance.now() - start) / 100) / 10;
		const events: [number, string][] = [];
		const act = (words: string, n: number, signal: NodeJS.Signals) => { events.push([at(), words]); process.kill(processes(pipes[n]!.pid!)[0]!.pid, signal); };
		let over = false;
		const loop = (async () => {
			while (!over) {
				const from = performance.now(), began = at();
				const code = await sh("curl -s -m 30 -o /dev/null -w '%{http_code}' http://deb.debian.org/debian/README");
				rows.push({ at: began, ms: Math.round(performance.now() - from), code });
				await sleep(200);
			}
		})();
		for (const [words, n, signal] of [["way 1 is silent", 0, "SIGSTOP"], ["way 1 goes on", 0, "SIGCONT"], ["way 2 is silent", 1, "SIGSTOP"], ["way 2 goes on", 1, "SIGCONT"], ["way 1 is dead", 0, "SIGKILL"]] as const) {
			await sleep(9000);
			act(words, n, signal);
		}
		await sleep(9000);
		over = true;
		await loop;
		const mid = (l: number[]) => l.sort((x, y) => x - y)[l.length >> 1];
		result.phases = [[0, "both ways work"] as [number, string], ...events].map(([from, words], i, all) => {
			const part = rows.filter((r) => r.at >= from && r.at < (all[i + 1]?.[0] ?? Infinity));
			return { from, words, requests: part.length, failed: part.filter((r) => r.code !== "200").length, medianMs: mid(part.map((r) => r.ms)), mostMs: Math.max(...part.map((r) => r.ms)) };
		});
	},
	/** The guest's own package manager, on the internet. */
	async packages() {
		await boot();
		const start = performance.now();
		result.out = (await sh(env.DISTRO === "debian" ? "apt-get update 2>&1 | tail -5" : "apk add jq 2>&1 | tail -5; echo '{\"a\":42}' | jq .a")).split("\n");
		result.seconds = round((performance.now() - start) / 1000);
	},
	/** The command CUT breaks the link in the middle of a download: does its sum stay correct? */
	async cut() {
		const bytes = mib * 2 ** 20;
		await boot();
		const good = await sh(`yes 0123456789abcdef | tr -d '\\n' | head -c ${bytes} | sha256sum`), start = performance.now();
		const sum = sh(`wget -qO- http://${seen}:${target}/bytes/${bytes} | sha256sum`).then((out) => {
			result.endedAtS = round((performance.now() - start) / 1000);
			return out;
		});
		await sleep(Number(env.CUT_MS ?? 700));
		result.cutAtS = round((performance.now() - start) / 1000);
		result.cut = execFileSync("sh", ["-c", env.CUT ?? "true"], { encoding: "utf8" }).trim().split("\n").length;
		result.sha256 = await sum === good ? "correct" : `WRONG: ${await sum}`;
	},
	/** The Wisp server ends in the middle of a download and comes back after 2 s. */
	async lost() {
		await boot();
		const start = performance.now(), at = () => round((performance.now() - start) / 1000);
		const first = sh(`wget -qO- http://${seen}:${target}/bytes/50000000000 | wc -c`).then((out) => { result.first = { endedAtS: at(), out }; });
		await sleep(3000);
		stop(wispServer);
		result.serverGoneAtS = at();
		await sleep(2000);
		wispServer = far(server, relay);
		result.serverBackAtS = at();
		const next = await sh(`for i in $(seq 20); do wget -T 5 -qO- http://${seen}:${target}/bytes/1000 | wc -c | grep -q 1000 && echo "try $i" && break; sleep 0.5; done`);
		result.next = { worksAtS: at(), out: next };
		await within(20_000, first);
	},
};

try {
	const run = cases[what];
	if (!run) throw new Error(`no case ${what}: ${Object.keys(cases).join(", ")}`);
	await run();
	console.log(JSON.stringify(result));
} finally {
	await b.close().catch(() => {});
	servers.forEach(stop);
}
process.exit(0);

// SPDX-License-Identifier: 0BSD
// The page of the bench: a Linux guest on one of the ways out, and the same
// work without a guest.

import * as uk from "unkernel/web";
import { doh, doorPorts, forward, guestNet, relayTokens, uplinks, wisp, withDoors, type GuestNet, type RelayFile } from "../src/index.ts";
import type { NetBackend } from "../src/unkernel.ts";

export interface Way {
	/** `upstream`: unkernel's Wisp client alone. `wisp`: the same client behind our transport. `tailscale`: its Tailscale client with an exit node. `forward`: the forward road of a relay. */
	kind: "upstream" | "wisp" | "tailscale" | "forward";
	relay?: RelayFile;
	url: string;
	lanes?: number;
	/** The MTU of the guest for the downloads of `compare`. */
	mtu?: number;
	tailscale?: { controlURL: string; controlPublicKey: string; authKey: string; exitNode: string };
}

const stopped: Uint8Array[][] = [];
const say = (line: string) => console.log(line);
let backend: NetBackend, ours: GuestNet | null = null, stack: uk.NetStack, vm: uk.KernelInstance, tail: Awaited<ReturnType<typeof uk.createTailscaleClient>> | undefined;

async function way(w: Way): Promise<void> {
	if (w.kind === "forward") {
		const tokens = relayTokens(w.relay!);
		// Two ways, each on its own half of the pool, and a door for each.
		const half = (n: number) => (port: number) => { const all = tokens.hosts(port); return all.length > 1 ? all.filter((_, i) => i % 2 === n) : [...all]; };
		const ways = [0, 1].map((n) => forward({ hosts: half(n), token: tokens.token, resolve: doh(), log: say }));
		const net = uplinks(ways.map((transport, n) => ({ name: `relay${n + 1}`, transport })), { log: say });
		Object.assign(globalThis, { net });
		backend = ours = guestNet(withDoors(net, doorPorts(["relay1", "relay2"]), (name) => ways[Number(name.slice(5)) - 1]), { log: say });
	} else if (w.kind === "wisp") {
		const transport = wisp({ client: (s) => uk.wispBackend(s), servers: w.url, ...(w.lanes && { lanes: w.lanes }), resolve: doh(), log: say });
		// As in the page of app/: a fault between the two showed in no run of the bench before.
		backend = ours = guestNet(uplinks([{ name: "own", transport }], { log: say }), { eagerPorts: [], log: say });
	} else backend = uk.wispBackend(w.url, { log: say });
	if (w.tailscale) {
		tail = await uk.createTailscaleClient({ hostname: "bench", ephemeral: true, log: say, ...w.tailscale });
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error(`tailscale: ${JSON.stringify(tail!.status()).slice(0, 600)}`)), 30_000);
			const look = setInterval(() => {
				if (!(tail!.status().exitNode as { usable?: boolean } | null)?.usable) return;
				clearInterval(look);
				clearTimeout(timer);
				resolve();
			}, 100);
			void tail!.start();
		});
	}
}

async function boot(o: { distro: string; memoryMiB: number }): Promise<string> {
	// Each connection goes to the way of its moment, so a run can change it.
	const now: NetBackend = { connect: (a, e) => backend.connect(a, e), udp: (a, e) => backend.udp!(a, e), lookup: (n) => backend.lookup(n) };
	stack = new uk.NetStack({ backend: now, hostLoopback: true, ...(tail && { tunnel: tail }), log: say });
	vm = await uk.createKernel({ distro: o.distro, memoryMiB: o.memoryMiB, net: stack, log: say });
	return sh("uname -r; cat /sys/class/net/eth0/mtu");
}

async function sh(line: string): Promise<string> {
	const r = await vm.exec("sh", ["-c", line], { user: "root" });
	return (r.stdout + r.stderr).trim();
}

/** Bytes that wait in the page: in NetStack, and in our backend. */
const waiting = () => ({
	stack: [...(stack?.tcp.values() ?? [])].reduce((n, c) => n + c.sendq.length, 0),
	held: ours?.stats().held ?? 0,
});

const median = (l: number[]) => l.sort((a, b) => a - b)[l.length >> 1] ?? 0;
const round = (n: number) => Math.round(n * 10) / 10;
const text = (s: string) => new TextEncoder().encode(s);

/** One connection with no guest: send `write`, read to the end or to `want` bytes. */
function one(host: string, port: number, write: string, want = Infinity): Promise<{ first: number; last: number; bytes: number }> {
	return new Promise((resolve, reject) => {
		const start = performance.now(), r = { first: 0, last: 0, bytes: 0 };
		let over = false;
		const finish = () => {
			if (over) return;
			over = true;
			r.last = performance.now() - start;
			resolve(r);
			c.destroy();
		};
		const c = backend.connect({ host, port }, {
			onConnect: () => c.write(text(write)),
			onData(d) {
				r.first ||= performance.now() - start;
				r.bytes += d.length;
				if (r.bytes >= want) finish();
			},
			onEnd: finish, onDrain() {},
			onClose(error) { if (error) reject(error); else finish(); },
		});
	});
}

const get = (bytes: number) => `GET /bytes/${bytes} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`;

/** The time from the connect to the first byte of an echo, one connection after the other. */
async function latency(host: string, port: number, n: number, gapMs = 0): Promise<number> {
	const list: number[] = [];
	for (let i = 0; i < n; i++) {
		list.push((await one(host, port, "x", 1)).first);
		if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
	}
	return round(median(list));
}

async function many(host: string, port: number, n: number, bytes: number): Promise<object> {
	const start = performance.now();
	const all = await Promise.allSettled(Array.from({ length: n }, () => one(host, port, get(bytes))));
	const good = all.flatMap((r) => r.status === "fulfilled" && r.value.bytes > bytes ? [r.value.first] : []);
	return { good: good.length, of: n, ms: round(performance.now() - start), firstByteMs: round(median(good)) };
}

async function download(host: string, port: number, bytes: number): Promise<object> {
	const r = await one(host, port, get(bytes));
	return { bytes: r.bytes, MBps: round(r.bytes / r.last / 1000) };
}

/** Connections whose reader stops after its first bytes. As NetStack does, it keeps what still comes. */
function stall(host: string, port: number, n: number, bytes: number): void {
	for (let i = 0; i < n; i++) {
		const kept: Uint8Array[] = [];
		stopped.push(kept);
		const c = backend.connect({ host, port }, {
			onConnect: () => c.write(text(get(bytes))),
			onData(d) {
				kept.push(d);
				c.pause();
			}, onEnd() {}, onDrain() {}, onClose() {},
		});
	}
}

const bench = { way, boot, sh, waiting, latency, many, download, stall, stats: () => ours?.stats() ?? null };
export type Bench = typeof bench;
Object.assign(globalThis, { bench });

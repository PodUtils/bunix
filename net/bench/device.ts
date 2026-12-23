// SPDX-License-Identifier: 0BSD
// What the guest's network card costs: one guest in Node on the sockets of
// the host, and each variant in turn in each round, so that the load of the
// machine is the same for all.
//   node bench/device.ts [down|up]
// Settings: UNKERNEL_DISTRO (the Alpine image), MIB, ROUNDS, VARIANTS,
// TARGET (a port).

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as uk from "unkernel";
import { leanStack } from "../src/device.ts";
import { guestNet } from "../src/index.ts";
import { nodeSockets } from "../src/node.ts";

const env = process.env, way = process.argv[2] ?? "down", mib = Number(env.MIB ?? 256), rounds = Number(env.ROUNDS ?? 7), port = Number(env.TARGET ?? 18260);
// Each variant is an MTU, with `L` for the lean card; the first one is the base.
const variants = (env.VARIANTS ?? "1500 1500L 9000L 15900L 32000L 65000 65000L").split(" ").map((v) => ({ mtu: parseInt(v), lean: v.endsWith("L") }));

const target = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "hosts.ts"), "target", String(port)], { stdio: ["pipe", "ignore", "inherit"] });
await new Promise((r) => setTimeout(r, 700));
let lean = false;
const Lean = leanStack(uk.NetStack), sum = uk.NetStack.prototype.l4csum;
/** The lean card, and the plain one while `lean` is false. */
class Card extends Lean {
	override l4csum(...args: Parameters<typeof sum>): number { return lean ? super.l4csum(...args) : sum.apply(this, args); }
}
const vm = await uk.createKernel({ distro: env.UNKERNEL_DISTRO!, memoryMiB: 256, net: new Card({ backend: guestNet(nodeSockets()), hostLoopback: true }) });
const sh = async (line: string) => {
	const r = await vm.exec("sh", ["-c", line], { user: "root" });
	return `${r.stdout}${r.stderr}`.trim();
};
const job = way === "down"
	? { line: `wget -qO /dev/null http://10.0.2.2:${port}/bytes/${mib * 2 ** 20} && echo ok`, good: "ok" }
	: { line: `dd if=/dev/zero bs=65536 count=${mib * 16} 2>/dev/null | nc 10.0.2.2 ${port + 2}`, good: `got ${mib * 2 ** 20} bytes` };

const rows = variants.map((v) => ({ ...v, MBps: [] as number[], cpu: [] as number[] }));
for (let round = -1; round < rounds; round++) {
	for (let i = 0; i < rows.length; i++) {
		const row = rows[(i + round + rows.length) % rows.length]!;
		lean = row.lean;
		await sh(`ip link set eth0 mtu ${row.mtu}`);
		const cpu = process.cpuUsage(), start = performance.now(), out = await sh(job.line);
		const s = (performance.now() - start) / 1000, used = process.cpuUsage(cpu);
		if (out !== job.good) throw new Error(`mtu ${row.mtu}: ${out}`);
		if (round < 0) continue; // The first round warms up.
		row.MBps.push(mib * 1.048576 / s);
		row.cpu.push((used.user + used.system) / 1e6 / (mib / 1024));
	}
}
const sorted = (l: number[]) => [...l].sort((a, b) => a - b), mid = (l: number[]) => sorted(l)[l.length >> 1]!;
const two = (n: number) => Math.round(n * 100) / 100;
console.log(`${way}, ${mib} MiB, ${rounds} rounds, mtu ${await sh("cat /sys/class/net/eth0/mtu")} at the end`);
for (const row of rows) {
	// Against the first variant of the same round: its median, its least and its most.
	const saved = row.cpu.map((c, i) => 1 - c / rows[0]!.cpu[i]!), s = sorted(saved);
	console.log(`mtu ${row.mtu} ${row.lean ? "no TCP sum" : "TCP sum   "}  ${Math.round(mid(row.MBps))} MB/s  ${two(mid(row.cpu))} CPU s/GiB  saves ${Math.round(mid(saved) * 100)} % (${Math.round(s[0]! * 100)} to ${Math.round(s.at(-1)! * 100)})`);
}
vm.stop();
target.kill();
process.exit(0);

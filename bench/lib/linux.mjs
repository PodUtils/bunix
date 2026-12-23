// SPDX-License-Identifier: 0BSD
// lib/system.mjs for Linux: control groups (version 2), /proc and flock.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { cpus as osCpus, loadavg } from "node:os";
import { join } from "node:path";
import { now, run, sleep } from "./host.mjs";

export const loads = loadavg;

/** Clock ticks (10 ms) from /proc/stat, for the listed CPUs or for all. */
function cpuTicks(cpuList) {
	const want = new Set(cpuList ? cpuList.map((c) => `cpu${c}`) : ["cpu"]);
	const t = { busy: 0, steal: 0 };
	for (const line of readFileSync("/proc/stat", "utf8").split("\n")) {
		const [name, ...f] = line.split(/\s+/);
		if (!want.has(name)) continue;
		const [user, nice, sys, , , irq, soft, steal] = f.map(Number);
		t.busy += user + nice + sys + irq + soft + steal;
		t.steal += steal;
	}
	return t;
}

/**
 * steal: the time that the hypervisor took, as a part of the busy time of the
 * CPUs of the group. One tick is below the resolution, so it is not counted.
 * foreignCpus: the CPU time of other programs on these CPUs, in CPUs.
 */
export async function watch(cpuList, ownCpuUs) {
	const t0 = now();
	const a = cpuTicks(cpuList);
	const own0 = ownCpuUs();
	const self0 = process.cpuUsage();
	return async () => {
		const b = cpuTicks(cpuList);
		const seconds = (now() - t0) / 1000;
		const busy = b.busy - a.busy;
		const stealTicks = b.steal - a.steal;
		const self = process.cpuUsage(self0);
		// With a CPU list, the harness runs on other CPUs (keepAway).
		const own = (ownCpuUs() - own0 + (cpuList ? 0 : self.user + self.system)) / 1e6;
		return { steal: stealTicks > 1 ? stealTicks / Math.max(1, busy) : 0, stealTicks, foreignCpus: Math.max(0, (busy - stealTicks) / 100 - own) / seconds, load: loadavg()[0] };
	};
}

/** Wait until the load of the last minute stays below the limit for a minute. */
export async function waitQuiet(limit, minutes) {
	const end = now() + minutes * 60_000;
	let since = 0;
	while (now() < end) {
		if (loadavg()[0] >= limit) since = 0;
		else if (!since) since = now();
		else if (now() - since >= 60_000) return true;
		await sleep(5000);
	}
	return false;
}

/** Hold a lock file with flock(1). The lock goes away with this process. */
export async function lockFile(path) {
	const t0 = now();
	const child = spawn("flock", [path, "sh", "-c", "echo held; cat >/dev/null"], { stdio: ["pipe", "pipe", "inherit"] });
	// A harness that ends while it waits must not stay in the queue.
	const leave = () => child.kill();
	process.once("exit", leave);
	child.once("exit", () => process.off("exit", leave));
	await new Promise((ok, bad) => {
		child.stdout.once("data", ok);
		child.once("exit", (code) => bad(new Error(`flock ${path}: exit ${code}`)));
		child.once("error", bad);
	});
	return {
		waitedMs: now() - t0,
		release: () => new Promise((done) => {
			child.once("exit", done);
			child.stdin.end();
		}),
	};
}

export async function keepAway(cpuList) {
	const rest = [...osCpus().keys()].filter((c) => !cpuList.includes(c));
	await run("taskset", ["-a", "-c", "-p", rest.join(","), String(process.pid)]);
}

const read = (path) => {
	try {
		return readFileSync(path, "utf8").trim();
	} catch {
		return null;
	}
};
const table = (text) => Object.fromEntries((text ?? "").split("\n").filter(Boolean).map((l) => l.split(" ")).map(([k, v]) => [k, Number(v)]));

/**
 * PSS of the processes, in bytes, in three parts. fileBytes are pages of files,
 * such as the program of the browser. They are not in the footprint: other
 * processes on the host that use the same file make this part smaller, and the
 * host can drop these pages. Only root can read a renderer in the sandbox,
 * so sudo reads the files. A process that ends during the read is left out.
 */
async function pss(pids) {
	const script = 'for p in "$@"; do [ -r /proc/$p/smaps_rollup ] || continue; echo "P $p $(tr "\\0" " " </proc/$p/cmdline | grep -o -- "--type=[a-z-]*" | head -n 1)"; cat /proc/$p/smaps_rollup 2>/dev/null; done; true';
	const { stdout } = await run("sudo", ["-n", "sh", "-c", script, "sh", ...pids.map(String)]);
	const out = { pss: 0, own: 0, fileBytes: 0, swapPss: 0, rss: 0, processes: 0, byType: {} };
	let type = "";
	for (const line of stdout.split("\n")) {
		const p = /^P \d+ (?:--type=)?(.*)$/.exec(line);
		if (p) {
			type = p[1] || "main";
			out.processes++;
			continue;
		}
		const m = /^(Rss|Pss|Pss_Anon|Pss_Shmem|Pss_File|SwapPss):\s+(\d+) kB$/.exec(line);
		if (!m) continue;
		const bytes = Number(m[2]) * 1024;
		if (m[1] === "Rss") out.rss += bytes;
		else if (m[1] === "Pss") out.pss += bytes;
		else if (m[1] === "Pss_File") out.fileBytes += bytes;
		else {
			if (m[1] === "SwapPss") out.swapPss += bytes;
			out.own += bytes;
			out.byType[type] = (out.byType[type] ?? 0) + bytes;
		}
	}
	return out;
}

let serial = 0;
/** slowdisk.sh stops the groups that can use its disk, and knows them by this name. */
export const UNIT = `${process.env.BENCH_UNIT ?? "podos-bench"}-${process.pid}`;
export const stopAll = () => run("sudo", ["-n", "systemctl", "stop", `${UNIT}-*.scope`]).catch(() => {});
/** End the groups of a session that was killed: systemd keeps them, and their programs would run on. */
export async function stopDead() {
	const name = UNIT.slice(0, UNIT.lastIndexOf("-"));
	const { stdout } = await run("systemctl", ["list-units", "--plain", "--no-legend", `${name}-*.scope`]);
	const dead = stdout.split("\n").map((l) => l.split(" ")[0]).filter((u) => u.startsWith(`${name}-`)).filter((u) => {
		const pid = /^(\d+)-\d+\.scope$/.exec(u.slice(name.length + 1))?.[1];
		return pid && !existsSync(`/proc/${pid}`);
	});
	if (dead.length) await run("sudo", ["-n", "systemctl", "stop", ...dead]);
	return dead;
}

/**
 * The groups are in a slice of their own at the top of the tree. There the
 * weight counts against all other programs. The weight of a group in
 * system.slice counts only against the other groups in system.slice.
 */
const SLICE = "podosbench.slice";
let weight = null;
async function setWeight(value) {
	if (weight === value) return;
	await run("sudo", ["-n", "systemctl", "set-property", "--runtime", SLICE, `CPUWeight=${value}`]);
	weight = value;
}
/** Remove the setting of the slice, unless another session still uses it. */
export async function cleanUp() {
	if (weight === null) return;
	const dir = `/sys/fs/cgroup/${SLICE}`;
	if (existsSync(dir) && readdirSync(dir).some((n) => n.endsWith(".scope"))) return;
	await run("sudo", ["-n", "systemctl", "revert", SLICE]);
	await run("sudo", ["-n", "systemctl", "stop", SLICE]);
	weight = null;
}

export class Group {
	/** root: the first process runs as root, to make namespaces. */
	constructor(profile, { root = false } = {}) {
		this.unit = `${UNIT}-${++serial}`;
		this.path = `/sys/fs/cgroup/${SLICE}/${this.unit}.scope`;
		this.weight = profile.cpuWeight ?? 100;
		this.args = ["-n", "systemd-run", "--scope", "-q", "--collect", `--slice=${SLICE}`, `--unit=${this.unit}`];
		if (!root) this.args.push(`--uid=${process.getuid()}`, `--gid=${process.getgid()}`);
		const set = (k, v) => v != null && this.args.push("-p", `${k}=${v}`);
		set("CPUAccounting", "yes");
		set("MemoryAccounting", "yes");
		set("AllowedCPUs", profile.cpus?.join(","));
		set("MemoryMax", profile.memoryMax);
		set("MemorySwapMax", profile.swapMax);
	}

	/** sudo removes the environment, so this method sets it again. */
	async start(command, { env = {}, stdio = ["ignore", "pipe", "pipe"] } = {}) {
		await setWeight(this.weight);
		const vars = Object.entries({ PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8", ...env }).map(([k, v]) => `${k}=${v}`);
		this.child = spawn("sudo", [...this.args, "env", "-i", ...vars, ...command], { stdio });
		this.exited = new Promise((done) => this.child.once("exit", (code, signal) => done({ code, signal })));
		for (let i = 0; i < 1000; i++) {
			if (existsSync(this.path) && this.pids().length) return this;
			if (this.child.exitCode !== null) break;
			await sleep(10);
		}
		await this.stop();
		throw new Error(`the group ${this.unit} did not start`);
	}

	pids = () => (read(`${this.path}/cgroup.procs`) ?? "").split("\n").filter(Boolean).map(Number);
	#number(file) {
		const v = read(`${this.path}/${file}`);
		return v === null || v === "max" ? null : Number(v);
	}
	cpuUs = () => table(read(`${this.path}/cpu.stat`)).usage_usec ?? 0;

	/** The numbers of the control group alone. They cost nothing, so a timed run can read them. */
	limits() {
		const { anon, file, shmem, kernel } = table(read(`${this.path}/memory.stat`));
		return { current: this.#number("memory.current"), peak: this.#number("memory.peak"), swap: this.#number("memory.swap.current"), swapPeak: this.#number("memory.swap.peak"), anon, file, shmem, kernel, events: table(read(`${this.path}/memory.events`)) };
	}

	async usage() {
		const p = await pss(this.pids());
		const group = this.limits();
		return { footprint: p.own, processes: p.processes, cpuUs: this.cpuUs(), peak: group.peak, detail: { ...p, group } };
	}

	async stop(graceMs = 0) {
		for (let t = 0; t < graceMs && this.pids().length; t += 50) await sleep(50);
		const left = this.pids().length;
		if (left) await run("sudo", ["-n", "systemctl", "stop", `${this.unit}.scope`]).catch(() => {});
		await this.exited;
		return left;
	}
}

const sudo = (root, argv) => (root ? run("sudo", ["-n", ...argv]) : run(argv[0], argv.slice(1)));
export const remove = (dir, { root = false } = {}) => sudo(root, ["rm", "-rf", "--one-file-system", dir]);

/**
 * Copy a prepared directory, then drop the copy from the page cache. Without
 * this step the first read of a run is a read of memory, and that memory does
 * not count for the control group.
 */
export async function copyCold(from, to, { root = false } = {}) {
	await remove(to, { root });
	await sudo(root, ["cp", "-a", "--sparse=always", from, to]);
	await dropCache(to, { root });
}

/** One sync of the file system, not one for each file: a slow disk has 8 ms for each. */
export async function dropCache(dir, { root = false } = {}) {
	const py = `
import os, stat, sys
for d, _, names in os.walk(sys.argv[1]):
    for n in names:
        p = os.path.join(d, n)
        if not stat.S_ISREG(os.lstat(p).st_mode): continue
        fd = os.open(p, os.O_RDONLY)
        os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
        os.close(fd)
`;
	await sudo(root, ["sync", "-f", dir]);
	await sudo(root, ["python3", "-I", "-c", py, dir]);
}

export const programVersion = async (path) => (await run(path, ["--version"])).stdout.trim();

export function browsers() {
	const dir = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.HOME, ".cache/ms-playwright");
	return (existsSync(dir) ? readdirSync(dir) : []).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse().map((d) => join(dir, d, "chrome-linux64/chrome"));
}

// SPDX-License-Identifier: 0BSD
// lib/system.mjs for Windows: job objects, with the helper tools/winjob.cs.
//
//   footprint  the private working set of all processes: the memory in RAM that
//              no other process shares. It is the equal of the anonymous memory
//              on Linux while Windows does not page out.
//   commit     the private commit. It counts against RAM plus page file, also
//              when nothing touched the pages.
//   peak       the largest commit of the job. A request that commitMax refused
//              counts too, so a peak above commitMax means "it was refused"
//   steal      a Windows guest cannot read it. watch() runs a fixed loop on the
//              measured CPUs before and after each timed command instead
//              (spinUs). A slow loop shows a slow host.
import { spawn } from "node:child_process";
import { closeSync, constants, existsSync, fsyncSync, openSync, readdirSync } from "node:fs";
import { cp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { cpus as osCpus } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { now, run, sleep } from "./host.mjs";

const HELPER = () => {
	const path = join(process.env.BENCH_WORK ?? "", "bin/windows/winjob.exe");
	if (!existsSync(path)) throw new Error(`${path} does not exist: run tools/setup-windows.sh`);
	return path;
};
const maskOf = (list) => (list ?? []).reduce((m, c) => m | (1n << BigInt(c)), 0n).toString(16);

/** Send one line, get one line. */
function talker(input, output) {
	const waiting = [];
	let ended = false;
	const end = () => {
		ended = true;
		for (const [, bad] of waiting.splice(0)) bad(new Error("winjob ended"));
	};
	createInterface({ input: output }).on("line", (l) => waiting.shift()?.[0](l)).on("close", end);
	output.once("close", end);
	return (line) => new Promise((ok, bad) => {
		if (ended) return bad(new Error("winjob ended"));
		waiting.push([ok, bad]);
		input.write(`${line}\n`);
	});
}

let meterProcess;
let ask;
function meter(line) {
	if (!meterProcess) {
		meterProcess = spawn(HELPER(), ["meter"], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
		ask = talker(meterProcess.stdin, meterProcess.stdout);
	}
	return ask(line).then(JSON.parse);
}

const busyUs = (times, list) => list.reduce((t, c) => t + times[c][1] + times[c][2] - times[c][0], 0);

export async function watch(cpuList, ownCpuUs) {
	const list = cpuList ?? [...osCpus().keys()];
	const spin = async () => {
		const all = [];
		for (const c of list.slice(0, 2)) all.push((await meter(`spin ${c}`))[0]);
		return all;
	};
	const before = await spin();
	const a = await meter("cpus");
	const own0 = await ownCpuUs();
	const self0 = process.cpuUsage();
	const t0 = now();
	return async () => {
		const seconds = (now() - t0) / 1000;
		const b = await meter("cpus");
		const own = (await ownCpuUs()) - own0;
		const self = process.cpuUsage(self0);
		const foreign = busyUs(b, list) - busyUs(a, list) - own - (cpuList ? 0 : self.user + self.system);
		return { steal: null, foreignCpus: Math.max(0, foreign / 1e6) / seconds, load: null, spinUs: [...before, ...(await spin())] };
	};
}

export const loads = () => [null, null, null];

/** Quiet: all programs use less than limit CPUs in each of twelve parts of 5 s. */
export async function waitQuiet(limit, minutes) {
	const end = now() + minutes * 60_000;
	const list = [...osCpus().keys()];
	for (let good = 0; now() < end; ) {
		const a = await meter("cpus");
		await sleep(5000);
		good = (busyUs(await meter("cpus"), list) - busyUs(a, list)) / 5e6 < limit ? good + 1 : 0;
		if (good === 12) return true;
	}
	return false;
}

/** Open the file without sharing. Windows closes it when this process ends. */
const EXCLUSIVE = 0x10000000; // UV_FS_O_EXLOCK
/**
 * The lock is not fair: a program that takes it again at once keeps all others
 * out. pauseMs: wait this long before the first try. A session uses it before
 * each round, so the programs that wait already come first. While the file
 * PATH.hold exists, a session starts no round: others have more urgent work.
 */
export async function lockFile(path, { pauseMs = 0 } = {}) {
	const t0 = now();
	const hold = () => pauseMs > 0 && existsSync(`${path}.hold`);
	let said = false;
	await sleep(pauseMs);
	for (;;) {
		if (hold()) {
			if (!said) console.error(`waiting: ${path}.hold exists`);
			said = true;
			await sleep(1000);
			continue;
		}
		try {
			const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | EXCLUSIVE);
			if (hold()) {
				closeSync(fd);
				continue;
			}
			return { waitedMs: now() - t0, release: async () => closeSync(fd) };
		} catch (e) {
			if (e.code !== "EBUSY" && e.code !== "EPERM" && e.code !== "EACCES") throw e;
			await sleep(100);
		}
	}
}

export async function keepAway(cpuList) {
	const others = [...osCpus().keys()].filter((c) => !cpuList.includes(c));
	// CPU 2n and 2n + 1 are one core where the processor has two threads for each.
	const cores = others.filter((c) => !cpuList.includes(c ^ 1));
	await meter(`affinity ${process.pid} ${maskOf(cores.length ? cores : others)}`);
}

let serial = 0;
const groups = new Set();
export const UNIT = `podos-bench-${process.pid}`;
export const stopAll = () => Promise.all([...groups].map((g) => g.stop(0).catch(() => {})));
/** Windows ends a job when the program that holds it ends, so nothing stays. */
export const stopDead = async () => [];
export async function cleanUp() {
	meterProcess?.stdin.end();
	meterProcess = null;
}

const BYTES = { M: 2 ** 20, G: 2 ** 30 };

export class Group {
	/**
	 * commitMax limits the private commit of the job: an allocation above it
	 * fails. Windows cannot limit the RAM of a job. cpuRate is the hard limit of
	 * the job for its CPU time, in CPUs. slow is the part of each CPU of the
	 * list that a helper with a high priority takes away.
	 */
	constructor(profile) {
		this.mask = maskOf(profile.cpus);
		this.rate = profile.cpuRate ? Math.round((profile.cpuRate / osCpus().length) * 10_000) : 0;
		this.slow = profile.slow;
		if (this.slow && !profile.cpus) throw new Error("slow needs a list of CPUs");
		this.commit = profile.commitMax ? parseInt(profile.commitMax) * BYTES[profile.commitMax.at(-1)] : 0;
		if (profile.memoryMax || profile.slowDisk) throw new Error("this profile needs Linux: Windows has no limit of the RAM of a job and no slow disk");
	}

	async start(command, { env = {}, stdio = ["ignore", "pipe", "pipe"] } = {}) {
		const pipe = `${UNIT}-${++serial}`;
		this.child = spawn(HELPER(), ["run", pipe, this.mask, String(this.commit), String(this.rate), "--", ...command], { stdio, windowsHide: true, env: { ...process.env, ...env } });
		this.exited = new Promise((done) => this.child.once("exit", (code, signal) => done({ code, signal })));
		for (let i = 0; ; i++) {
			const socket = await new Promise((ok) => {
				const s = connect(`\\\\.\\pipe\\${pipe}`, () => ok(s)).once("error", () => ok(null));
			});
			if (socket) {
				socket.on("error", () => {});
				this.ask = talker(socket, socket);
				break;
			}
			if (i > 500 || this.child.exitCode !== null) throw new Error(`the job did not start: ${command[0]}`);
			await sleep(20);
		}
		groups.add(this);
		if (this.slow) this.brake = spawn(HELPER(), ["slow", this.mask, String(Math.round(this.slow * 100))], { stdio: ["pipe", "ignore", "inherit"], windowsHide: true });
		return this;
	}

	cpuUs = async () => Number(await this.ask("cpu"));
	limits = async () => JSON.parse(await this.ask("limits"));

	async usage() {
		const u = JSON.parse(await this.ask("usage"));
		const byType = {};
		for (const p of u.list) byType[p.type] = (byType[p.type] ?? 0) + p.private;
		return { footprint: u.private, commit: u.commit, processes: u.processes, cpuUs: u.cpuUs, peak: u.peakCommit, detail: { ...u, byType } };
	}

	async stop(graceMs = 0) {
		groups.delete(this);
		const left = await this.ask(`stop ${graceMs}`).then(Number, () => 0);
		await this.exited;
		this.brake?.stdin.end(); // it ends when its input ends, also when this program dies
		return left;
	}
}

export const remove = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });

export async function copyCold(from, to) {
	await remove(to);
	await cp(from, to, { recursive: true });
	await dropCache(to);
}

/**
 * Write the file to the disk, then open it with FILE_FLAG_NO_BUFFERING. NTFS
 * drops the cached pages of a file at such an open, if no program has it open.
 */
const NO_BUFFERING = 0x02000000; // UV_FS_O_DIRECT
export async function dropCache(dir) {
	for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
		if (!e.isFile()) continue;
		const path = join(e.parentPath, e.name);
		const fd = openSync(path, "r+");
		fsyncSync(fd);
		closeSync(fd);
		closeSync(openSync(path, constants.O_RDONLY | NO_BUFFERING));
	}
}

/** msedge.exe --version opens a window, so the version comes from the file. */
export async function programVersion(path) {
	const { stdout } = await run("powershell.exe", ["-NoProfile", "-Command", "$i = (Get-Item -LiteralPath $env:P).VersionInfo; $i.ProductName + ' ' + $i.ProductVersion"], { env: { ...process.env, P: path } });
	return stdout.trim();
}

export function browsers() {
	const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
	return ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"].flatMap((p) => roots.map((r) => join(r, p)));
}

// SPDX-License-Identifier: 0BSD
// Memory and idle CPU. "Memory" is the footprint of all processes of the target
// (lib/system.mjs), minus that of the same browser on about:blank. RSS counts
// shared pages many times, and the memory functions of the page do not see all
// wasm memory.
import { now, sleep } from "../lib/host.mjs";

const MB = 1024 * 1024;
export const SETTLE_MS = 5000;
export const IDLE_SECONDS = 30;
const REST_MS = 40_000;

/** Before the boot: the browser on about:blank. */
export async function blank(target, withIdle) {
	await sleep(SETTLE_MS);
	const s = await target.stats();
	const out = { footprint: s.footprint, commit: s.commit, processes: s.processes };
	if (withIdle) out.idle = await cpuShare(target);
	return out;
}

async function cpuShare(target) {
	const a = (await target.stats()).cpuUs;
	const t0 = now();
	await sleep(IDLE_SECONDS * 1000);
	return ((await target.stats()).cpuUs - a) / 1000 / (now() - t0);
}

/** A browser that dies has a small footprint: the guest must answer after the reading. */
async function reading(c) {
	const s = await c.target.stats();
	await c.exec("true");
	return s;
}

async function point(c, id) {
	const s = await reading(c);
	await c.record(id, { unit: "MiB", value: (s.footprint - (c.blank?.footprint ?? 0)) / MB, blank: c.blank?.footprint, footprint: s.footprint, blankCommit: c.blank?.commit, commit: s.commit, processes: s.processes, detail: s.detail });
}

/**
 * With --rest a second point follows after 40 s without input: Chromium then has
 * given back the buffers of the downloads and the memory of its compilers.
 */
async function points(c, id) {
	await sleep(SETTLE_MS);
	await point(c, id);
	if (!c.options.rest) return;
	await sleep(REST_MS);
	await point(c, `${id}-rest`);
}

export const memoryPrompt = (c) => points(c, "memory-prompt");

export async function idle(c) {
	const share = await cpuShare(c.target);
	await c.record("idle-cpu", { unit: "% of a CPU", value: (share - c.blank.idle) * 100, blank: c.blank.idle, guest: share });
}

/** After the other checks: the memory of a used guest that has no page cache. */
export async function memoryUsed(c) {
	await c.exec("sync; echo 3 >/proc/sys/vm/drop_caches");
	await points(c, "memory-used");
}

/**
 * In a new boot: write a file of 128 MiB to /tmp (memory), remove it, wait.
 * The value is the part that the host did not get back. It needs a new boot:
 * a used guest puts the file in pages that the host gave it before, and then
 * the value is 0 although nothing came back.
 */
export async function release(c) {
	const total = async () => (await reading(c)).footprint;
	await sleep(SETTLE_MS);
	const before = await total();
	const r = await c.exec("dd if=/dev/urandom of=/tmp/big bs=1M count=128 2>/dev/null && wc -c </tmp/big");
	if (r.stdout.trim() !== String(128 * MB)) throw new Error(`dd: ${r.stdout}${r.stderr}`);
	const full = await total();
	await c.exec("rm /tmp/big; echo 3 >/proc/sys/vm/drop_caches");
	await sleep(10_000);
	await c.record("memory-kept", { unit: "MiB of 128", value: ((await total()) - before) / MB, withFile: (full - before) / MB });
}

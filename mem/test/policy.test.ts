// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMeminfo, parseStopped } from "../src/agent.ts";
import { GuestLink, HostLink } from "../src/netlink.ts";
import { decide, DEFAULT_POLICY, type PolicyInput } from "../src/policy.ts";

const MiB = 1048576, T = 1e9;
const base: PolicyInput = { now: T, hidden: false, hiddenSince: T - 60_000, quietSince: T - 60_000, lastAt: T - 3_600_000, held: 400 * MiB, needed: 60 * MiB, sessions: 0 };

test("the policy", () => {
	const d = (o: Partial<PolicyInput>, p = {}) => decide({ ...base, ...o }, { ...DEFAULT_POLICY, ...p });
	assert.equal(d({}), "compact");
	assert.equal(d({ quietSince: Infinity }), "none", "the guest is busy");
	assert.equal(d({ quietSince: T - 3000 }), "none", "not quiet for long enough");
	assert.equal(d({ quietSince: T - 6000, hidden: true }), "compact", "a hidden page waits less");
	assert.equal(d({ sessions: 1 }), "none", "a program of the host runs");
	assert.equal(d({ held: 100 * MiB }), "none", "too small a gain");
	assert.equal(d({ held: 1000 * MiB, needed: 850 * MiB }), "none", "too small a part");
	assert.equal(d({ lastAt: T - 30_000 }), "none", "just compacted");
	assert.equal(d({ lastAt: T - 90_000 }), "compact", "a very large gain does not wait");
	assert.equal(d({ lastAt: T - 90_000, held: 200 * MiB }), "none");
	assert.equal(d({}, { whenVisible: false }), "none");
	assert.equal(d({ hidden: true, held: 0 }, { whenHidden: "suspend" }), "suspend");
	assert.equal(d({ hidden: true }, { whenHidden: "nothing" }), "none");
	assert.equal(d({ hidden: true, held: 0, hiddenSince: T - 700_000 }), "suspend", "hidden for a long time");
	assert.equal(d({ hidden: false, held: 0, hiddenSince: T - 700_000 }), "none");
	assert.equal(d({ hidden: true, held: 0, hiddenSince: T - 700_000, quietSince: Infinity }), "none");
	assert.equal(d({ hidden: true, held: 0, hiddenSince: T - 700_000 }, { suspendAfterMs: Infinity }), "none");
});

test("meminfo", () => {
	const m = parseMeminfo("MemTotal:  1000 kB\nMemFree:  400 kB\nMemAvailable: 700 kB\nBuffers: 10 kB\nCached: 300 kB\nSwapCached: 5 kB\nShmem: 50 kB\nSwapTotal: 0 kB\n");
	assert.deepEqual(m, { total: 1000 * 1024, free: 400 * 1024, available: 700 * 1024, cached: 260 * 1024, shmem: 50 * 1024, swapTotal: 0, swapFree: 0 });
});

test("frames keep their order over a change of the guest, and none is lost", async () => {
	const toCard: number[] = [];
	let give: (f: Uint8Array) => void = () => {};
	const host = new HostLink({
		attach: (k: never) => (give = (f) => (k as { receiveFrame(f: Uint8Array): void }).receiveFrame(f)),
		send: (f) => void toCard.push(f[0]! | (f[1]! << 8)),
	});
	const frame = (n: number) => Uint8Array.of(n & 255, n >> 8);
	const got: number[] = [], ports: MessagePort[] = [];
	let n = 0, sent = 0;
	const tick = setInterval(() => { for (let i = 0; i < 5; i++) give(frame(n++)); }, 1);
	for (let round = 0; round < 6; round++) {
		const c = new MessageChannel();
		ports.push(c.port1, c.port2);
		host.connect(c.port1);
		const guest = new GuestLink(c.port2, new Uint8Array(6));
		guest.attach({ receiveFrame: (f) => void got.push(f[0]! | (f[1]! << 8)) });
		for (let i = 0; i < 20; i++) {
			guest.send(frame(sent++));
			await new Promise((r) => setTimeout(r, 2));
		}
		await guest.pause();
		const at = got.length;
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(got.length, at, "no frame comes in the pause");
		guest.close();
	}
	clearInterval(tick);
	await new Promise((r) => setTimeout(r, 20));
	for (const p of ports) p.close();
	assert.ok(got.length > 100);
	assert.deepEqual(got, got.map((_, i) => i));
	assert.deepEqual(toCard, toCard.map((_, i) => i));
	assert.equal(toCard.length, sent);
	assert.equal(host.dropped, 0);
});

test("stopped programs", () => {
	const t = "1 (init) S 0 1\n131 (sh) T 1 131\n140 (a) b (c) t 1 140\n141 (T) S 1 141\n";
	assert.deepEqual(parseStopped(t), ["sh[131]", "a) b (c[140]"]);
	assert.deepEqual(parseStopped(""), []);
});

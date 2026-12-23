// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { GuestAgent } from "../src/agent.ts";
import { GuestLink, HostLink, wakes } from "../src/netlink.ts";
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

/** A guest whose program answers with these lines, cut in small pieces. */
function guest(answers: Record<string, string>, piece = 7): { agent: GuestAgent; asked: string[] } {
	const asked: string[] = [], out = new TransformStream<Uint8Array, Uint8Array>(), w = out.writable.getWriter();
	const stdin = new WritableStream<Uint8Array | string>({ async write(line) {
		asked.push(String(line));
		const a = answers[String(line).trim()];
		if (a === undefined) return void w.close();
		const b = new TextEncoder().encode(`${a}\n`);
		void (async () => { for (let i = 0; i < b.length; i += piece) await w.write(b.slice(i, i + piece)); })();
	} });
	return { agent: new GuestAgent({ stdin, stdout: out.readable, kill() {} }), asked };
}

test("the program of the guest: each question gets its own answer", async () => {
	const m = { total: 9, free: 8, available: 7, cached: 6, shmem: 5, swapTotal: 4, swapFree: 3 };
	const { agent, asked } = guest({ m: JSON.stringify(m), s: '{"stopped":[{"pid":131,"name":"sh"},{"pid":140,"name":"a_ b"}]}', d: '{"ok":true}', x: '{"ok":false}' });
	const [a, b, , c] = await Promise.all([agent.mem(), agent.stopped(), agent.dropCaches(), agent.mem()]);
	assert.deepEqual([a, b, c], [m, ["sh[131]", "a_ b[140]"], m]);
	assert.deepEqual(asked, ["m\n", "s\n", "d\n", "m\n"]);
	await assert.rejects(agent.ask("x"), { code: "guest-refused" });
	assert.deepEqual(await agent.mem(), m, "it goes on after a refusal");
	await assert.rejects(agent.ask("end"), { code: "guest-silent" });
});

test("only a frame that brings something wakes a parked guest", () => {
	const tcp = (flags: number, data: number, pad = 0) => {
		const f = new Uint8Array(54 + data + pad), dv = new DataView(f.buffer);
		dv.setUint16(12, 0x0800);
		f[14] = 0x45;
		dv.setUint16(16, 40 + data);
		f[23] = 6;
		f[46] = 5 << 4;
		f[47] = flags;
		return f;
	};
	const udp = tcp(0, 8), arp = new Uint8Array(42), v6 = new Uint8Array(74);
	udp[23] = 17;
	arp[12] = 8;
	arp[13] = 6;
	v6[12] = 0x86;
	v6[13] = 0xdd;
	assert.deepEqual([tcp(0x18, 100), tcp(0x10, 1), tcp(2, 0), tcp(0x12, 0), udp, v6].map(wakes), [true, true, true, true, true, true]);
	// An acknowledgement (also one with the padding of a short frame), the end of a connection, a reset, ARP.
	assert.deepEqual([tcp(0x10, 0), tcp(0x10, 0, 6), tcp(0x11, 0), tcp(4, 0), arp].map(wakes), [false, false, false, false, false]);
});

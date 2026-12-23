// SPDX-License-Identifier: 0BSD
// The page's side of the agent against a guest that this file plays.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent, AGENT_VERSION, MAX_FRAME } from "../../src/agent.ts";

const enc = new TextEncoder(), dec = new TextDecoder();
const frame = (type: string, id: number, d: Uint8Array | string = "") => {
	const b = typeof d === "string" ? enc.encode(d) : d, f = new Uint8Array(9 + b.length), dv = new DataView(f.buffer);
	dv.setUint32(0, b.length + 5, true);
	f[4] = type.charCodeAt(0);
	dv.setUint32(5, id, true);
	f.set(b, 9);
	return f;
};

class Guest {
	got: { type: string; id: number; text: string; bytes: number }[] = [];
	dropped: string[] = [];
	copied: string[] = [];
	files: { name: string; data: Blob }[] = [];
	agent = new Agent({
		write: (f) => {
			const dv = new DataView(f.buffer, f.byteOffset);
			assert.equal(dv.getUint32(0, true), f.length - 4, "one frame in each write");
			this.got.push({ type: String.fromCharCode(f[4]!), id: dv.getUint32(5, true), text: f.length < 500 ? dec.decode(f.subarray(9)) : "", bytes: f.length - 9 });
		},
		drop: (why) => this.dropped.push(why), copy: async (t) => void this.copied.push(t), onFile: (name, data) => this.files.push({ name, data }), clipMs: 100,
	});
	say(...f: Uint8Array[]): void {
		for (const x of f) this.agent.receive(x);
	}
	of(type: string) {
		return this.got.filter((g) => g.type === type);
	}
}
const greeted = (can = "clipboard files size layout") => {
	const g = new Guest();
	g.say(frame("h", 0, `${AGENT_VERSION} ${can}`));
	return g;
};
const turn = () => new Promise((r) => setTimeout(r, 5));

test("two clipboard writes and one answer: the answered one ends at once, the other one at its limit", async () => {
	const g = greeted(), ends: string[] = [];
	const a = g.agent.setClipboard("one").then(() => ends.push("one")), b = g.agent.setClipboard("two").then(() => ends.push("two"));
	const [one, two] = g.of("C");
	assert.notEqual(one!.id, two!.id);
	g.say(frame("k", two!.id));
	await turn();
	assert.deepEqual(ends, ["two"]);
	await Promise.all([a, b]);
	assert.deepEqual(ends, ["two", "one"]);
});

test("nothing is sent before the greeting, and the size and the layout follow it", () => {
	const g = new Guest();
	g.agent.size(1280, 720, 96);
	g.agent.layout("de");
	assert.equal(g.got.length, 0);
	g.say(frame("h", 0, `${AGENT_VERSION} clipboard files size layout`));
	assert.deepEqual(g.got.map((x) => x.type + x.text), ["S1280 720 96", "Kde "]);
	const old = greeted("clipboard");
	old.agent.size(1, 2, 3);
	assert.equal(old.got.length, 0, "a guest without this ability is not asked");
});

test("another version is refused, and nothing more is read", () => {
	const g = new Guest();
	g.say(frame("h", 0, `${AGENT_VERSION + 1} clipboard`), frame("c", 0, "text"));
	assert.equal(g.agent.up, false);
	assert.match(g.dropped[0]!, /version 2/);
	assert.deepEqual(g.copied, []);
});

test("a frame above the limit, or below the smallest, ends the connection", async () => {
	for (const n of [MAX_FRAME + 1, 0xffffffff, 4, 0]) {
		const g = greeted(), waits = g.agent.setClipboard("x"), head = new Uint8Array(4);
		new DataView(head.buffer).setUint32(0, n, true);
		g.say(head);
		assert.equal(g.dropped.length, 1, String(n));
		await waits;
	}
});

test("frames in pieces of any size give the same", async () => {
	const all = [frame("h", 0, `${AGENT_VERSION} files`), frame("f", 7, "photo.jpg"), frame("d", 7, new Uint8Array(70_000).fill(5)), frame("d", 7, "end"), frame("c", 0, "grüße"), frame("e", 7)];
	const whole = new Uint8Array(await new Blob(all as BlobPart[]).arrayBuffer());
	for (const step of [1, 3, 4096, 65_536, whole.length]) {
		const g = new Guest();
		for (let at = 0; at < whole.length; at += step) g.agent.receive(whole.slice(at, at + step));
		assert.equal(g.files.length, 1, `pieces of ${step}`);
		assert.equal(g.files[0]!.data.size, 70_003);
		assert.deepEqual(g.copied, ["grüße"]);
	}
});

test("an upload waits for answers, gives the path, and fails when the guest says so or goes", async () => {
	const g = greeted(), f = new File([new Uint8Array(20 * 65_536)], "big");
	const p = g.agent.upload(f);
	await turn();
	const id = g.of("F")[0]!.id;
	assert.equal(g.of("D").length, 8, "eight parts on their way at most");
	for (let i = 0; i < 20; i++) {
		g.say(frame("a", id));
		await turn();
	}
	assert.equal(g.of("D").length, 20);
	assert.equal(g.of("E").length, 1);
	g.say(frame("p", id, "/home/user/Downloads/big"));
	assert.equal(await p, "/home/user/Downloads/big");

	const q = g.agent.upload(f), next = g.agent.upload(new File(["x"], "small"));
	await turn();
	g.say(frame("x", g.of("F")[1]!.id, "No space left on device"));
	await assert.rejects(q, /No space/);
	await turn();
	assert.equal(g.of("F").length, 3, "the next file goes on");
	g.agent.reset();
	await assert.rejects(next, /the desktop ended/);
});

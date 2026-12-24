// SPDX-License-Identifier: 0BSD
// The page's side of the agent against a guest that this file plays.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent, AGENT_VERSION, MAX_FRAME, type Offered } from "../../src/agent.ts";
import { cleanName } from "../../src/save.ts";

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
	/** How long after a copy of the user a copy of the guest counts as one of the user. */
	static copyMs = 60;
	got: { type: string; id: number; text: string; bytes: number }[] = [];
	dropped: string[] = [];
	copied: string[] = [];
	files: Offered[] = [];
	saved: { name: string; data: Blob }[] = [];
	refused: string[] = [];
	noCopy: string[] = [];
	/** Characters of each text that the user is asked about. */
	asked: number[] = [];
	agent = new Agent({
		write: (f) => {
			const dv = new DataView(f.buffer, f.byteOffset);
			assert.equal(dv.getUint32(0, true), f.length - 4, "one frame in each write");
			this.got.push({ type: String.fromCharCode(f[4]!), id: dv.getUint32(5, true), text: f.length < 500 ? dec.decode(f.subarray(9)) : "", bytes: f.length - 9 });
		},
		drop: (why) => this.dropped.push(why), copy: async (t) => void this.copied.push(t), clipMs: 100, copyMs: Guest.copyMs,
		onFile: (f) => this.files.push(f), save: (name, data) => this.saved.push({ name, data }), onRefused: (name) => this.refused.push(name), onCopy: (n) => this.asked.push(n), onNoCopy: (why) => this.noCopy.push(why),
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
	const a = g.agent.setClipboard("one").then((ok) => ends.push(`one ${ok}`)), b = g.agent.setClipboard("two").then((ok) => ends.push(`two ${ok}`));
	const [one, two] = g.of("C");
	assert.notEqual(one!.id, two!.id);
	g.say(frame("k", two!.id));
	await turn();
	assert.deepEqual(ends, ["two true"]);
	await Promise.all([a, b]);
	assert.deepEqual(ends, ["two true", "one false"]);
});

test("nothing is sent before the greeting, and the size and the layout follow it", () => {
	const g = new Guest();
	g.agent.size(1280, 720, 96);
	g.agent.layout("de");
	assert.equal(g.got.length, 0);
	g.say(frame("h", 0, `${AGENT_VERSION} clipboard files size layout`));
	assert.deepEqual(g.got.map((x) => x.type + x.text), [`H${AGENT_VERSION}`, "S1280 720 96", "Kde "]);
	const old = greeted("clipboard");
	old.agent.size(1, 2, 3);
	assert.deepEqual(old.of("S"), [], "a guest without this ability is not asked");
});

test("another version is refused, and nothing more is read", () => {
	const g = new Guest();
	// In one piece, and more of it later.
	const h = frame("h", 0, `${AGENT_VERSION + 1} clipboard`), c = frame("c", 0, "text"), both = new Uint8Array(h.length + c.length);
	both.set(h);
	both.set(c, h.length);
	g.say(both, frame("h", 0, `${AGENT_VERSION} clipboard`), c);
	assert.equal(g.got.length, 0);
	assert.equal(g.agent.up, false);
	assert.ok(g.dropped[0]!.includes(`version ${AGENT_VERSION + 1}`));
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
		Guest.copyMs = 60_000;
		const g = new Guest();
		Guest.copyMs = 60;
		g.agent.userCopies();
		for (let at = 0; at < whole.length; at += step) g.agent.receive(whole.slice(at, at + step));
		assert.equal(g.files.length, 1, `pieces of ${step}`);
		assert.equal(g.files[0]!.size, 70_003);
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

test("a file that the guest cannot read to its end is not offered", () => {
	const g = greeted();
	g.say(frame("f", 3, "a.txt"), frame("d", 3, "half"), frame("z", 3), frame("e", 3), frame("f", 4, "b.txt"), frame("d", 4, "whole"), frame("e", 4));
	assert.deepEqual(g.files.map((f) => f.name), ["b.txt"]);
	assert.deepEqual(g.of("T").map((x) => x.id), [4], "the guest hears that the page has the second one");
});

test("a file is saved only when the user says so, and one time", async () => {
	const g = greeted();
	g.say(frame("f", 1, "a.txt"), frame("d", 1, "text"), frame("e", 1), frame("f", 2, "b.txt"), frame("e", 2));
	assert.equal(g.saved.length, 0);
	g.files[1]!.drop();
	g.files[1]!.save();
	g.files[0]!.save();
	g.files[0]!.save();
	assert.deepEqual(g.saved.map((f) => f.name), ["a.txt"]);
	assert.equal(await g.saved[0]!.data.text(), "text");
});

test("a file above the limit, parts of all files above it, and too many files are refused", () => {
	const g = greeted(), part = new Uint8Array(MAX_FRAME - 5);
	g.say(frame("f", 1, "endless"));
	const full = frame("d", 1, part);
	for (let i = 0; i < 80 && !g.refused.length; i++) g.say(full);
	assert.deepEqual(g.refused, ["endless"]);
	assert.deepEqual(g.of("N").map((x) => x.id), [1]);
	g.say(full, frame("e", 1));
	assert.equal(g.files.length, 0);
	for (let i = 10; i < 40; i++) g.say(frame("f", i, `f${i}`), frame("d", i, "x"), frame("e", i));
	assert.equal(g.files.length, 20);
	assert.equal(g.of("N").length, 11);
	g.files[0]!.save();
	g.say(frame("f", 50, "more"), frame("e", 50));
	assert.equal(g.files.length, 21, "there is room again");
});

test("a name from the guest shows what it is", () => {
	assert.equal(cleanName("photo\u202Egpj.exe"), "photogpj.exe");
	assert.equal(cleanName("../../a\\b:c\u0000\n.txt"), "_.._a_b_c.txt");
	assert.equal(cleanName(" .. "), "file");
	assert.equal(cleanName("Grüße 漢字 (2).pdf"), "Grüße 漢字 (2).pdf");
	assert.equal([...cleanName(`${"é".repeat(400)}.pdf`)].length, 120);
	assert.match(cleanName(`${"é".repeat(400)}.pdf`), /\.pdf$/);
});

test("one copy soon after the keys for it goes into the clipboard by itself, and no other", async () => {
	const g = greeted();
	g.say(frame("c", 0, "first"));
	g.agent.userCopies();
	await turn();
	assert.deepEqual([g.copied, g.asked], [[], [5]], "the keys after the copy do not take it");
	g.say(frame("c", 0, "second"), frame("c", 0, "third!"));
	await turn();
	assert.deepEqual([g.copied, g.asked], [["second"], [5, 6]]);
	g.agent.userCopies();
	g.agent.userCopies();
	g.say(frame("c", 0, "4th"), frame("c", 0, "5th"));
	await turn();
	assert.deepEqual(g.copied.splice(1), ["4th", "5th"], "one for each time");
	g.agent.userCopies();
	await new Promise((r) => setTimeout(r, 80));
	g.say(frame("c", 0, "late"));
	await turn();
	assert.deepEqual([g.copied, g.asked], [["second"], [5, 6, 4]]);
	g.agent.acceptCopy();
	await turn();
	assert.deepEqual(g.copied, ["second", "late"]);
	g.agent.userCopies();
	g.agent.reset();
	g.say(frame("h", 0, `${AGENT_VERSION} clipboard`), frame("c", 0, "of another session"));
	g.agent.reset();
	g.agent.acceptCopy();
	await turn();
	assert.deepEqual(g.copied, ["second", "late"]);
});

test("duplicate answers to copies already requested cannot write the same PC text a second time", async () => {
	const g = greeted("clipboard");
	g.agent.userCopies();
	g.agent.userCopies();
	g.say(frame("c", 0, "editor"));
	await turn();
	g.say(frame("c", 0, "editor"));
	await turn();
	assert.deepEqual(g.copied, ["editor"]);
	g.agent.userCopies();
	g.say(frame("c", 0, "editor"));
	await turn();
	assert.deepEqual(g.copied, ["editor", "editor"], "a new request can copy the same text again");
});

test("the volume from the guest is a whole number from 0 to 100", () => {
	const set: number[] = [], agent = new Agent({ write() {}, onVolume: (v) => set.push(v) });
	agent.receive(frame("h", 0, `${AGENT_VERSION} files`));
	for (const v of ["40", "0", "101", "-1", "", "1e1", "x", "100"]) agent.receive(frame("v", 0, v));
	assert.deepEqual(set, [40, 0, 100]);
});

test("a paste right after a return waits for the agent", async () => {
	const g = new Guest(), up = g.agent.whenUp(500);
	assert.equal(await g.agent.whenUp(20), false);
	g.say(frame("h", 0, `${AGENT_VERSION} clipboard`));
	assert.equal(await up, true);
	g.agent.reset();
	assert.deepEqual([g.agent.up, g.agent.known], [false, true]);
});

test("a new PC paste retires pending copies of the previous guest selection", async () => {
	const g = greeted("clipboard");
	g.agent.userCopies();
	g.agent.userCopies();
	g.say(frame("c", 0, "editor"));
	const taken = g.agent.setClipboard("new PC text");
	g.say(frame("k", g.of("C")[0]!.id), frame("c", 0, "editor"));
	assert.equal(await taken, true);
	assert.deepEqual(g.copied, ["editor"], "the late copy must not overwrite the new PC clipboard");
	assert.deepEqual(g.asked, [6], "the late text can still be accepted explicitly");
});

test("the page knows whether the guest still has the text of the PC", async () => {
	const g = greeted("clipboard");
	assert.equal(g.agent.holds, false);
	const taken = g.agent.setClipboard("from the PC");
	g.say(frame("k", g.of("C")[0]!.id));
	assert.equal(await taken, true);
	assert.equal(g.agent.holds, true);
	g.agent.userCopies();
	g.say(frame("o", 0));
	assert.equal(g.agent.holds, false, "a program copied a picture");
	assert.deepEqual(g.noCopy, ["other"]);
	g.say(frame("o", 0, "long"));
	assert.deepEqual(g.noCopy, ["other"], "the user did not ask for this one");
	assert.equal(greeted("clipboard holds").agent.holds, true, "a text of an earlier page");
	assert.equal(greeted("clipboard holds").agent.can.has("holds"), false);
});

test("a file that waits for its turn does not go to the next connection", async () => {
	const g = greeted(), read = Promise.withResolvers<ArrayBuffer>(), started = Promise.withResolvers<void>();
	const slow = { name: "first.txt", size: 1, slice: () => ({ arrayBuffer: () => (started.resolve(), read.promise) }) } as unknown as File;
	const both = Promise.allSettled([g.agent.upload(slow), g.agent.upload(new File([], "second.txt"))]);
	await started.promise;
	g.agent.reset();
	g.say(frame("h", 0, `${AGENT_VERSION} files`));
	read.resolve(new Uint8Array([65]).buffer);
	assert.deepEqual((await both).map((r) => r.status), ["rejected", "rejected"]);
	assert.deepEqual(g.of("F").map((f) => f.text), ["first.txt"]);
});

test("many small parts of a file do not become many objects", async () => {
	const Real = globalThis.Blob;
	let most = 0;
	globalThis.Blob = class extends Real {
		constructor(parts: BlobPart[] = [], o?: BlobPropertyBag) {
			super(parts, o);
			most = Math.max(most, parts.length);
		}
	};
	try {
		const g = greeted();
		g.say(frame("f", 1, "a.txt"));
		for (let i = 0; i < 300; i++) g.say(frame("d", 1, i % 3 ? String(i % 10) : ""));
		g.say(frame("e", 1));
		g.files[0]!.save();
		assert.equal(await g.saved[0]!.data.text(), Array.from({ length: 300 }, (_, i) => (i % 3 ? String(i % 10) : "")).join(""));
		assert.ok(most <= 32, `one blob of ${most} parts`);
	} finally {
		globalThis.Blob = Real;
	}
});

test("a device is asked for once, used when X reads it, and made again by an agent that started again", () => {
	const g = greeted("sync hid"), hello = frame("h", 0, `${AGENT_VERSION} sync hid`), wanted = () => g.of("I").map((f) => [...f.text].map((c) => c.charCodeAt(0)));
	assert.equal(g.agent.takes("touch"), false);
	assert.equal(g.agent.takes("touch"), false);
	assert.deepEqual(wanted(), [[100, 1]]);
	g.say(frame("i", 0, Uint8Array.of(1)));
	assert.equal(g.agent.takes("touch"), true);
	assert.equal(g.agent.takes("pen"), false);
	// A return of the machine: the agent went on, and tells it again.
	g.agent.reset();
	g.say(hello, frame("i", 0, Uint8Array.of(1)));
	assert.equal(g.agent.takes("touch"), true);
	// A new agent has none.
	g.agent.reset();
	assert.equal(g.agent.takes("touch"), false, "without an agent there is no device");
	g.say(hello);
	assert.equal(g.agent.takes("touch"), false);
	assert.deepEqual(wanted().at(-1), [100, 3]);
});

test("a copy that began in time is one of the user, however long its text takes", async () => {
	const g = greeted("clipboard");
	g.agent.userCopies();
	g.agent.userCopies();
	g.say(frame("n", 0));
	await new Promise((r) => setTimeout(r, 80));
	// The second one never began: its time is over. And who began without the user stays a question.
	g.say(frame("c", 0, "long"), frame("n", 0), frame("c", 0, "a program"));
	await turn();
	assert.deepEqual([g.copied, g.asked], [["long"], [9]]);
});

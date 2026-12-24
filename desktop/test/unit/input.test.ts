// SPDX-License-Identifier: 0BSD
// The wheel of the page in the patched SDK (sdk/patches/0002), and touch and pen on their way.

import assert from "node:assert/strict";
import { test } from "node:test";
import { hidFrame } from "../../src/hid.ts";
import { InputLine, type Input } from "../../src/line.ts";
import { Touch } from "../../src/touch.ts";

const { InputHost, INPUT_SMALL_STEPS, INPUT_TABLET } = await import(`${process.env.OUT ?? new URL("../../../app/.work", import.meta.url).pathname}/sdk/js/core/input.ts`) as typeof import("unkernel-sdk/core/input.ts");
if (!InputHost.prototype.tabletScroll) throw new Error("This SDK is older than sdk/patches/0002-desktop-devices.patch. Build it again: app/build.sh sdk");

/** What the guest reads: type, code, value. */
function guest(mask: number) {
	const memory = new WebAssembly.Memory({ initial: 1 }), host = new InputHost({ enabled: true, memory: () => memory, raise: () => {} });
	const io = host.imports() as { wasm_driver_input_state(m: number): void; wasm_driver_input_read(at: bigint, n: bigint): bigint };
	io.wasm_driver_input_state(1 << INPUT_TABLET | mask);
	return { host, read: () => {
		const n = Number(io.wasm_driver_input_read(0n, 64n)), v = new DataView(memory.buffer), out: string[] = [];
		for (let i = 0; i < n; i++) if (v.getUint16(i * 12 + 2, true)) out.push(`${v.getUint16(i * 12 + 4, true)}:${v.getInt32(i * 12 + 8, true)}`);
		return out.join(" ");
	} };
}

test("small steps of the wheel, with a click for each 120 of them", () => {
	const { host, read } = guest(INPUT_SMALL_STEPS);
	host.tabletScroll(50, 0);
	host.tabletScroll(50, 0);
	assert.equal(read(), "11:50 11:50");
	host.tabletScroll(50, -240);
	assert.equal(read(), "11:50 8:1 12:-240 6:-2");
	// 30 are left; the other way begins again.
	host.tabletScroll(-100, 0);
	assert.equal(read(), "11:-100");
	host.tabletScroll(-20, 0);
	assert.equal(read(), "11:-20 8:-1");
});

test("a kernel without small steps gets whole clicks of the wheel, and nothing to the side", () => {
	const { host, read } = guest(0);
	host.tabletScroll(100, 500);
	assert.equal(read(), "");
	host.tabletScroll(20, 0);
	assert.equal(read(), "8:1");
});

const event = (type: string, id: number, x: number, more: object = {}) => ({ type, pointerId: id, pointerType: "touch", clientX: x, buttons: 1, getCoalescedEvents: () => [], ...more }) as unknown as PointerEvent;
const place = (e: MouseEvent) => ({ x: e.clientX / 100, y: 0.5 });

test("fingers have numbers of their own, and one that began as the mouse stays the mouse", () => {
	const sent: Input[] = [];
	let there = false;
	const t = new Touch({ takes: () => there }, place, (m) => sent.push(m));
	assert.equal(t.event(event("pointerdown", 7, 10), true), false);
	there = true;
	assert.equal(t.event(event("pointermove", 7, 11), true), false);
	assert.equal(t.event(event("pointerup", 7, 11), false), false);
	t.event(event("pointerdown", 8, 10), true);
	t.event(event("pointerdown", 9, 20), true);
	t.event(event("pointerup", 8, 10), false);
	t.event(event("pointerdown", 10, 30), true);
	t.letGo();
	assert.deepEqual(sent.map((m) => (m.t === "touch" ? m.points.map((p) => `${p.id}@${p.x}`).join(" ") : m.t)), ["0@0.1", "0@0.1 1@0.2", "1@0.2", "1@0.2 0@0.3", ""]);
});

test("a pen has each point of its line, and leaves when the page lets go", () => {
	const sent: Input[] = [], t = new Touch({ takes: () => true }, place, (m) => sent.push(m)), pen = { pointerType: "pen", pressure: 0.5, tiltX: 10, tiltY: -5 };
	// A line that the mouse began.
	assert.equal(t.event(event("pointermove", 1, 5, pen), true), false);
	t.event(event("pointerdown", 1, 10, pen), true);
	t.event(event("pointermove", 1, 30, { ...pen, getCoalescedEvents: () => [event("pointermove", 1, 20, pen), event("pointermove", 1, 30, pen)] }), true);
	t.event(event("pointerup", 1, 30, { ...pen, buttons: 0, pressure: 0 }), true);
	t.event(event("lostpointercapture", 1, 30, { ...pen, buttons: 0, pressure: 0 }), false);
	t.letGo();
	assert.deepEqual(sent.map((m) => (m.t === "pen" ? [m.x, m.near, m.tip, m.pressure] : m.t)), [[0.1, true, true, 0.5], [0.2, true, true, 0.5], [0.3, true, true, 0.5], [0.3, true, false, 0], [0.3, false, false, 0]]);
	assert.deepEqual([...hidFrame({ t: "pen", near: true, tip: true, button: false, eraser: true, x: 1, y: 0, pressure: 1, tiltX: -3, tiltY: 3 })], [112, 1 | 8 | 16, 0xff, 0x7f, 0, 0, 0xff, 0x0f, 0xfd, 3]);
	assert.deepEqual([...hidFrame({ t: "touch", points: [] })], [116]);
});

test("a line of the pen goes on in a change of the worker, and a new one is of the mouse while no agent is there", () => {
	const sent: Input[] = [], pen = { pointerType: "pen", pressure: 0.5, tiltX: 0, tiltY: 0 };
	let there = true;
	const t = new Touch({ takes: () => there }, place, (m) => sent.push(m));
	assert.equal(t.event(event("pointerdown", 1, 10, pen), true), true);
	there = false;
	assert.equal(t.event(event("pointermove", 1, 20, pen), true), true);
	assert.equal(sent.length, 2);
	t.forget();
	assert.equal(t.event(event("pointermove", 1, 30, pen), true), false);
	assert.equal(t.event(event("pointerup", 1, 30, { ...pen, buttons: 0 }), true), false);
	assert.equal(t.event(event("pointerdown", 1, 40, pen), true), false);
	assert.equal(sent.length, 2);
	there = true;
	assert.equal(t.event(event("pointermove", 1, 45, { ...pen, buttons: 0 }), true), true);
});

test("a pen over the screen whose device goes away draws its next line as the mouse", () => {
	const sent: Input[] = [], pen = { pointerType: "pen", pressure: 0, tiltX: 0, tiltY: 0 };
	let there = true;
	const t = new Touch({ takes: () => there }, place, (m) => sent.push(m));
	assert.equal(t.event(event("pointermove", 1, 10, { ...pen, buttons: 0 }), true), true);
	there = false;
	assert.equal(t.event(event("pointerdown", 1, 10, { ...pen, pressure: 0.5 }), true), false);
	assert.equal(t.event(event("pointermove", 1, 20, { ...pen, pressure: 0.5 }), true), false);
	assert.equal(t.event(event("pointerup", 1, 20, { ...pen, buttons: 0 }), true), false);
	assert.equal(sent.length, 1);
});

test("a letter after a touch waits until the program had the touch", async () => {
	const sent: Input[] = [], asked: unknown[] = [], go: (() => void)[] = [];
	const l = new InputLine((m) => sent.push(m), () => {}, (check) => {
		asked.push(check);
		return new Promise<void>((ok) => go.push(ok));
	});
	l.send({ t: "touch", points: [{ id: 0, x: 0, y: 0 }] });
	l.send({ t: "touch", points: [] });
	l.send({ t: "key", code: 30, down: true });
	assert.deepEqual([sent.length, asked], [2, ["client"]]);
	go.shift()!();
	await new Promise((r) => setTimeout(r));
	assert.equal(sent.at(-1)!.t, "key");
	l.clear(false);
});

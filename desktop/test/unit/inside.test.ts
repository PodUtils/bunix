// SPDX-License-Identifier: 0BSD
// The pointer that stays on the desktop (src/inside.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { Inside } from "../../src/inside.ts";

function world() {
	const doc = Object.assign(new EventTarget(), {
		pointerLockElement: null as unknown,
		exitPointerLock() { doc.pointerLockElement = null; doc.dispatchEvent(new Event("pointerlockchange")); },
	});
	const drawn: { style: Record<string, string>; isConnected: boolean; remove(): void }[] = [];
	const box = {
		ownerDocument: doc, clientWidth: 200, clientHeight: 100, asked: 0, refuses: false,
		getBoundingClientRect: () => ({ left: 10, top: 20 }),
		async requestPointerLock() {
			box.asked++;
			if (box.refuses) throw new Error("no");
			doc.pointerLockElement = box;
			doc.dispatchEvent(new Event("pointerlockchange"));
		},
		append: (e: { isConnected: boolean }) => (e.isConnected = true),
	};
	(globalThis as { document?: unknown }).document = { createElement: () => {
		const e = { style: {}, isConnected: false, remove() { e.isConnected = false; } };
		drawn.push(e);
		return e;
	} };
	const i = new Inside(box as unknown as HTMLElement, new AbortController().signal);
	return { box, doc, i, picture: drawn[0]!, at: () => i.at(event(0, 0), { left: 10, top: 20 }) };
}
const event = (clientX: number, clientY: number, movementX = 0, movementY = 0) => ({ clientX, clientY, movementX, movementY }) as MouseEvent;

test("the pointer goes on from where it was, and stops at the edges", async () => {
	const { i, at, picture } = world();
	i.moved(event(60, 50));
	assert.deepEqual(i.at(event(60, 50), { left: 10, top: 20 }), { x: 50, y: 30 }, "free: the place of the event");
	await i.take();
	assert.equal(i.on, false, "nobody wants it");
	i.wanted = true;
	await i.take();
	assert.equal(i.on, true);
	assert.deepEqual(at(), { x: 50, y: 30 });
	i.moved(event(60, 50, 7, -4));
	assert.deepEqual(at(), { x: 57, y: 26 });
	i.moved(event(60, 50, 1000, 1000));
	assert.deepEqual(at(), { x: 199, y: 99 });
	i.moved(event(60, 50, -1000, -1000));
	assert.deepEqual(at(), { x: 0, y: 0 });
	assert.equal(picture.style.transform, "translate(-1px, -1px)", "the arrow has its tip at the place");
});

test("the page draws the pointer of Linux while it has it, and only then", async () => {
	const { i, picture } = world();
	i.draw({ url: "data:x", width: 16, height: 16, hotX: 4, hotY: 5 });
	assert.equal(picture.isConnected, false);
	i.wanted = true;
	i.moved(event(30, 40));
	await i.take();
	assert.deepEqual([picture.isConnected, picture.style.width, picture.style.transform], [true, "16px", "translate(16px, 15px)"]);
	i.draw("none");
	assert.equal(picture.isConnected, false, "a program hides it");
	i.draw(null);
	assert.equal(picture.isConnected, true, "the usual arrow");
	i.free();
	assert.equal(picture.isConnected, false);
});

test("a browser that refuses is asked again by the next click", async () => {
	const { i, box } = world();
	i.wanted = box.refuses = true;
	await i.take();
	assert.equal(i.on, false);
	box.refuses = false;
	await i.take(event(110, 70));
	assert.equal(i.on, true);
	assert.deepEqual(i.at(event(0, 0), { left: 10, top: 20 }), { x: 100, y: 50 }, "where the click was");
});

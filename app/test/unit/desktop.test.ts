// SPDX-License-Identifier: 0BSD

import assert from "node:assert/strict";
import test from "node:test";
import { DesktopSlot } from "../../src/desktop.ts";
import type { App } from "../../src/main.ts";
import type { MachineRecord } from "../../src/machines.ts";

test("a later click or a guest fault cancels a pending desktop switch", async () => {
	const nodes = new Map<string, { hidden: boolean; textContent: string; onclick?: () => void }>();
	const element = (id: string) => {
		let node = nodes.get(id);
		if (!node) nodes.set(id, node = { hidden: id === "desktop", textContent: "" });
		return node;
	};
	const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
	Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: element } });
	try {
		const writes: { view: MachineRecord["desktopView"]; finish: () => void }[] = [];
		const session = Object.assign(new EventTarget(), {
			record: { id: "test", desktopView: false }, without: [], system: { desktop: { memoryMiB: 512 } }, memoryMiB: 1024,
			set: (settings: Partial<MachineRecord>) => new Promise<void>((finish) => writes.push({ view: settings.desktopView, finish })),
		});
		const slot = new DesktopSlot({ session } as unknown as App);
		slot.reset();
		await Promise.resolve();
		element("m-desktop").onclick!();
		element("m-desktop").onclick!();
		assert.deepEqual(writes.map((w) => w.view), [true, false]);
		assert.equal(element("desktop").hidden, true);
		writes[0]!.finish();
		await new Promise<void>((done) => setImmediate(done));
		assert.equal(element("desktop").hidden, true);
		writes[1]!.finish();
		await new Promise<void>((done) => setImmediate(done));
		assert.equal(element("term").hidden, false);
		assert.equal(element("m-desktop").textContent, "Start desktop");

		element("m-desktop").onclick!();
		session.dispatchEvent(new CustomEvent("off", { detail: "guest-fault" }));
		assert.deepEqual(writes.slice(2).map((w) => w.view), [true, false]);
		writes[2]!.finish();
		writes[3]!.finish();
		await new Promise<void>((done) => setImmediate(done));
		assert.equal(element("desktop").hidden, true);
	} finally {
		if (previous) Object.defineProperty(globalThis, "document", previous);
		else Reflect.deleteProperty(globalThis, "document");
	}
});

test("two interrupted desktop starts keep later visits in the terminal during a pending write", async (t) => {
	const nodeForPage = () => Object.assign(new EventTarget(), {
		hidden: false, textContent: "", replaceChildren() {}, focus() {}, append() {},
	});
	const nodes = new Map<string, ReturnType<typeof nodeForPage>>();
	const element = (id: string) => {
		let node = nodes.get(id);
		if (!node) nodes.set(id, node = nodeForPage());
		return node;
	};
	const stored = new Map<string, string>();
	const globals = { document: { getElementById: element }, localStorage: {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => stored.set(key, value),
	} };
	for (const [key, value] of Object.entries(globals)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { configurable: true, value });
		t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
	}

	const choices: boolean[] = [];
	const session = Object.assign(new EventTarget(), {
		release: { parts: {} }, record: { id: "test", desktopView: true }, without: [], system: { desktop: { memoryMiB: 512 } }, memoryMiB: 1024,
		set: (change: { desktopView: boolean }) => {
			choices.push(change.desktopView);
			return new Promise<void>(() => {});
		},
	});
	const app = { session, note() {}, content: { keep: () => new Promise<void>(() => {}) } } as unknown as App;
	for (const hidden of [false, false, true, true]) {
		nodes.clear();
		new DesktopSlot(app).reset();
		await new Promise<void>((done) => setImmediate(done));
		assert.equal(element("desktop").hidden, hidden);
	}
	assert.deepEqual(choices, [false, false]);
	assert.equal(element("m-desktop").textContent, "Start desktop");
});

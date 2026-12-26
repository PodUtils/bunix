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
			record: { id: "test", desktopView: null }, without: [], system: { desktop: { memoryMiB: 512 } }, memoryMiB: 1024,
			set: (settings: Partial<MachineRecord>) => new Promise<void>((finish) => writes.push({ view: settings.desktopView, finish })),
		});
		const slot = new DesktopSlot({ session } as unknown as App);
		slot.reset();
		await Promise.resolve();
		element("m-desktop").onclick!();
		element("m-desktop").onclick!();
		assert.deepEqual(writes.map((w) => w.view), [{ misses: 0 }, null]);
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
		assert.deepEqual(writes.slice(2).map((w) => w.view), [{ misses: 0 }, null]);
		writes[2]!.finish();
		writes[3]!.finish();
		await new Promise<void>((done) => setImmediate(done));
		assert.equal(element("desktop").hidden, true);
	} finally {
		if (previous) Object.defineProperty(globalThis, "document", previous);
		else Reflect.deleteProperty(globalThis, "document");
	}
});

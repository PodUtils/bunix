// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { DesktopSlot } from "../../src/desktop.ts";
import type { App } from "../../src/main.ts";

test("two concurrent program lists share one cold desktop start", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "window-slot-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const dir = join(root, "c", "part");
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "desktop.mjs"), `
		export default {
			starts: 0, programs: null, show() {},
			async start() {
				this.starts++;
				const programs = { ready: async () => this.programs === programs };
				this.programs = programs;
			}
		};
	`);
	const page = pathToFileURL(root + "/");
	const part = (await import(new URL("c/part/desktop.mjs", page).href)).default;
	const elements = new Map<string, object>();
	const old = Object.getOwnPropertyDescriptor(globalThis, "document");
	Object.defineProperty(globalThis, "document", { configurable: true, value: {
		getElementById(id: string) {
			if (!elements.has(id)) elements.set(id, {});
			return elements.get(id);
		},
	} });
	t.after(() => {
		if (old) Object.defineProperty(globalThis, "document", old);
		else Reflect.deleteProperty(globalThis, "document");
	});
	const slot = new DesktopSlot({
		page, content: { async keep() {} },
		session: { memoryMiB: 256, system: { desktop: { part: "part", module: "desktop.mjs", memoryMiB: 128 } }, release: { parts: {} } },
	} as unknown as App);
	const [first, second] = await Promise.all([slot.programs(), slot.programs()]);
	assert.equal(part.starts, 1);
	assert.ok(first);
	assert.equal(first, second);
	assert.equal(first, slot.running);
	assert.equal(await first.ready(), true);
});

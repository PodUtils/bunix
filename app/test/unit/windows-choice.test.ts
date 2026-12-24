// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import type { App } from "../../src/main.ts";
import type { Session } from "../../src/session.ts";
import { programWindows } from "../../src/windows/product.ts";

test("only the selected desktop feature starts the program window owner", (t) => {
	const win = new EventTarget();
	const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
	Object.defineProperty(globalThis, "window", { configurable: true, value: win });
	t.after(() => {
		if (previous) Object.defineProperty(globalThis, "window", previous);
		else Reflect.deleteProperty(globalThis, "window");
	});
	const messages = t.mock.method(win, "addEventListener");
	const app = { page: new URL("https://example.invalid/") } as App;
	const session = Object.assign(new EventTarget(), {
		system: { desktop: {}, features: { "program-windows": { recommended: true } } },
		record: { id: "aa".repeat(16), features: ["desktop"] }, o: { host: { view: {} } },
	});
	assert.equal(programWindows(app, session as unknown as Session), null);
	assert.equal(messages.mock.callCount(), 0);
	session.record.features.push("program-windows");
	const owner = programWindows(app, session as unknown as Session);
	assert.ok(owner);
	try {
		assert.equal(messages.mock.callCount(), 1);
	} finally {
		owner.close();
	}
});

// SPDX-License-Identifier: 0BSD
// The first visit on a host without the headers for isolation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePage } from "../../src/update.ts";

test("a service worker that cannot be installed does not hold up the page", { timeout: 5000 }, async () => {
	const installing = Object.assign(new EventTarget(), { state: "installing" });
	const serviceWorker = Object.assign(new EventTarget(), { controller: null, register: async () => ({ installing, waiting: null, active: null }), ready: new Promise(() => {}) });
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker } });
	Object.assign(globalThis, { crossOriginIsolated: false, isSecureContext: true, sessionStorage: { getItem: () => null, setItem() {} }, location: { reload: () => assert.fail("a page loads again for nothing") } });
	const got = updatePage("build");
	await new Promise((r) => setTimeout(r, 20));
	installing.state = "redundant";
	installing.dispatchEvent(new Event("statechange"));
	assert.equal(await got, false);
});

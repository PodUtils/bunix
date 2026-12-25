// SPDX-License-Identifier: 0BSD
// Two builds of the site in one browser. The page says its build when it asks
// for site.json, so a tab that is slow or does not answer gets its own facts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MemCaches } from "./fakes.ts";
import { BUILD, OLD, ORIGIN, worker } from "./sw-world.ts";
import { loadSite } from "../../src/site.ts";
import { entryBuild } from "../../src/update.ts";

test("a tab of an older build gets the facts of that build, also if it answers nobody", { timeout: 3000 }, async () => {
	const store = new MemCaches(), a = await worker({}, OLD, store);
	await a.life("install");
	await a.life("activate");
	const b = await worker({}, BUILD, store);
	await b.life("install");
	await b.life("activate");
	// The main thread of this tab is busy: it never says its build.
	Object.assign((globalThis as unknown as { clients: object }).clients, { get: async () => ({ postMessage() {} }) });
	const of = async (build: string | undefined) => {
		const old = Object.getOwnPropertyDescriptor(globalThis, "fetch")!;
		Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: (u: URL) => b.ask(u.href.slice(ORIGIN.length)) });
		try {
			return (await loadSite(new URL(ORIGIN), build)).site.build;
		} finally {
			Object.defineProperty(globalThis, "fetch", old);
		}
	};
	const t0 = performance.now();
	assert.deepEqual([await of(OLD), await of(BUILD)], [OLD, BUILD]);
	assert.ok(performance.now() - t0 < 400, "nobody was asked");
	assert.equal(await of("not-a-build"), BUILD, "a wrong name gets the facts of the worker's build");
});

test("the build of a script comes from its address", () => {
	assert.equal(entryBuild(`${ORIGIN}linux/p/${OLD}/app.js`), OLD);
	assert.equal(entryBuild(`${ORIGIN}src/main.ts`), undefined);
});

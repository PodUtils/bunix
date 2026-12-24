// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig, shellFilesKept } from "../../src/site.ts";
import { shellKept } from "../../src/update.ts";
import { MemCaches } from "./fakes.ts";

test("offline readiness needs every shell response in the current build cache", async () => {
	const page = new URL("https://site.example/linux/"), build = "abc123def456", name = `bunix-shell-${build}`;
	const app = `p/${build}/app.js`, style = `p/${build}/app.css`, list = ["./", "site.json", "config.json", "releases.json", app, style, "icon.svg", `c/${"1".repeat(64)}/release.json`];
	const site = { format: 1 as const, build, release: "1".repeat(64), shell: list };
	const storage = new MemCaches(), c = await storage.open(name), other = await storage.open("bunix-shell-old");
	const previousCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
	const previousWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
	Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: (key: string) => storage.open(key), has: async (key: string) => storage.all.has(key) } });
	Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => ({ active: {} }) } });
	try {
		for (const f of [...list, "installed-at"]) {
			const key = new URL(f, page).href;
			const body = f === "site.json" ? JSON.stringify(site) : f;
			await c.put(key, new Response(body));
			await other.put(key, new Response(body));
		}
		assert.equal(await shellFilesKept(c, build, page), true);
		assert.equal(await shellKept(site, page), true);
		for (const f of [app, style, ...list.filter(f => f !== app && f !== style), "installed-at"]) {
			const key = new URL(f, page).href, kept = await c.match(key);
			await c.delete(new Request(key));
			assert.equal(await shellFilesKept(c, build, page), false, `missing manifest entry ${f}`);
			assert.equal(await shellKept(site, page), false, `missing ${f} in this build`);
			await c.put(key, kept!);
			assert.equal(await shellKept(site, page), true);
		}
	} finally {
		if (previousWorker) Object.defineProperty(navigator, "serviceWorker", previousWorker);
		else Reflect.deleteProperty(navigator, "serviceWorker");
		if (previousCaches) Object.defineProperty(globalThis, "caches", previousCaches);
		else Reflect.deleteProperty(globalThis, "caches");
	}
});

test("a mistake in the settings of the owner never stops the page", () => {
	const none = { mirrors: undefined, spare: undefined, relayFile: undefined, relay: undefined, hosts: {} };
	for (const x of [null, 7, "x", []]) assert.deepEqual(readConfig(x), {});
	assert.deepEqual(readConfig({}), none);
	assert.deepEqual(readConfig({ mirrors: "https://a/", spare: [1], relayFile: ["x"], relay: 7, hosts: [], other: 1 }), none);
	assert.deepEqual(readConfig({ mirrors: ["https://a/", "http://[", "m/"], spare: ["r/"], relayFile: "relay.json", relay: "wss://r/", hosts: { a: "https://b/", c: ["https://d/"], e: 5 } }),
		{ mirrors: ["https://a/", "m/"], spare: ["r/"], relayFile: "relay.json", relay: ["wss://r/"], hosts: { a: "https://b/", c: ["https://d/"] } });
});

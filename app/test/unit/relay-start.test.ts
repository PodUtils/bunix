// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { readRelay, relayAddresses } from "../../src/relay-setting.ts";
import type { Road } from "../../src/net-worker.ts";
import { FakeHost, settle } from "./fakes.ts";
import { world } from "./session-world.ts";

test("each Linux start reads the current relay setting", async t => {
	const site = ["wss://site.invalid/"], personal = ["wss://personal.invalid/"];
	let saved: string[] | null = null;
	let wakes = 0;
	const roads: Road[] = [];
	t.mock.method(FakeHost.prototype, "makeWorker", () => ({
		postMessage(m: Road | { t: "wake" }) { if (m.t === "road") roads.push(m); else if (m.t === "wake") wakes++; }, terminate() {},
	}));
	const w = await world({ session: {
		readRelay: () => saved, config: { relay: site, relayFile: "relays.json" },
	} });
	t.after(() => w.s.end());
	await w.s.start();
	await settle();
	const siteOrder = { t: "road", relay: site, siteWisp: true, file: "http://site/relays.json", mirrors: {} };
	assert.deepEqual(roads, [siteOrder]);
	saved = personal;
	w.host.show(false);
	w.host.show(true);
	assert.equal(wakes, 1);
	await w.s.wake();
	assert.deepEqual(roads, [siteOrder]);
	await w.s.restart();
	w.made[0]!.end("halt", 0);
	await w.at(2);
	assert.deepEqual(roads, [siteOrder, { ...siteOrder, relay: personal, siteWisp: false, file: null }]);
	saved = null;
	await w.s.restart();
	w.made[1]!.end("halt", 0);
	await w.at(3);
	assert.equal(roads.length, 3);
	assert.deepEqual(roads[2], siteOrder);
});

test("only a cleared setting enables the site relays", async t => {
	const storage = { getItem(): string | null { return null; } };
	const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
	t.after(() => {
		if (original) Object.defineProperty(globalThis, "localStorage", original);
		else Reflect.deleteProperty(globalThis, "localStorage");
	});
	const site = ["wss://site.invalid/"], personal = ["wss://own.invalid/"];
	const siteFile = "http://site/relays.json";
	const cases = [
		{ raw: undefined, relay: [], file: null },
		{ raw: "{", relay: [], file: null },
		{ raw: "12", relay: [], file: null },
		{ raw: "null", relay: [], file: null },
		{ raw: '[""]', relay: [], file: null },
		{ raw: '["ws://outside.invalid/"]', relay: [], file: null },
		{ raw: JSON.stringify(personal), relay: personal, file: null },
		{ raw: null, relay: site, file: siteFile },
		{ raw: "[]", relay: site, file: siteFile },
	];
	const roads: Road[] = [];
	t.mock.method(FakeHost.prototype, "makeWorker", () => ({
		postMessage(m: Road | { t: "wake" }) { if (m.t === "road") roads.push(m); }, terminate() {},
	}));
	for (const c of cases) {
		storage.getItem = () => {
			if (c.raw === undefined) throw new DOMException("Storage is unavailable", "SecurityError");
			return c.raw;
		};
		const w = await world({ session: { readRelay, config: { relay: site, relayFile: "relays.json" } } });
		try {
			await w.s.start();
			assert.deepEqual(roads.splice(0), [{ t: "road", relay: c.relay, siteWisp: c.relay === site, file: c.file, mirrors: {} }]);
		} finally {
			await w.s.end();
		}
	}
});

test("saving relay addresses keeps each WebSocket path and query", () => {
	const addresses = ["ws://localhost:5432/wisp", "wss://relay.invalid/ws/?region=west"];
	assert.deepEqual(relayAddresses(addresses.join(" ")), addresses);
});

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig } from "../../src/site.ts";

test("a mistake in the settings of the owner never stops the page", () => {
	const none = { mirrors: undefined, spare: undefined, relayFile: undefined, relay: undefined, hosts: {} };
	for (const x of [null, 7, "x", []]) assert.deepEqual(readConfig(x), {});
	assert.deepEqual(readConfig({}), none);
	assert.deepEqual(readConfig({ mirrors: "https://a/", spare: [1], relayFile: ["x"], relay: 7, hosts: [], other: 1 }), none);
	assert.deepEqual(readConfig({ mirrors: ["https://a/", "http://[", "m/"], spare: ["r/"], relayFile: "relay.json", relay: "wss://r/", hosts: { a: "https://b/", c: ["https://d/"], e: 5 } }),
		{ mirrors: ["https://a/", "m/"], spare: ["r/"], relayFile: "relay.json", relay: ["wss://r/"], hosts: { a: "https://b/", c: ["https://d/"] } });
});

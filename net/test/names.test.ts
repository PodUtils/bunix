// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Names } from "../src/names.ts";
import { Memory } from "./memory.ts";

test("real addresses, one question for each name, and the others of an answer", async () => {
	const memory = new Memory(), names = new Names(memory);
	memory.names["a.example/4"] = { addresses: ["192.0.2.1", "192.0.2.2"], ttl: 60 };
	const [one, two] = await Promise.all([names.lookup("a.example"), names.lookup("A.Example.")]);
	assert.deepEqual(one, ["192.0.2.1", "192.0.2.2"]);
	assert.deepEqual(two, one);
	await names.lookup("a.example");
	assert.deepEqual(memory.asked, ["a.example/4"]);
	assert.deepEqual(names.real("192.0.2.2"), { host: "192.0.2.2", others: ["192.0.2.1"] });
	assert.deepEqual(await names.lookup("192.0.2.9"), ["192.0.2.9"]);
});

test("a name with IPv6 alone gets a stand-in address", async () => {
	const memory = new Memory(), names = new Names(memory);
	memory.names["six.example"] = { addresses: [], ttl: 1 };
	memory.names["six.example/6"] = { addresses: ["2001:db8::1", "2001:db8::2"], ttl: 60 };
	const got = await names.lookup("six.example");
	assert.deepEqual(got, ["198.18.0.1", "198.18.0.2"]);
	assert.deepEqual(names.real("198.18.0.1"), { host: "2001:db8::1", others: ["2001:db8::2"] });
});

test("a missing name is ENOTFOUND, a failure is not", async () => {
	const memory = new Memory(), names = new Names(memory);
	await assert.rejects(names.lookup("no.example"), { code: "ENOTFOUND" });
	await assert.rejects(names.lookup("no.example"), { code: "ENOTFOUND" });
	assert.equal(memory.asked.length, 1);
	memory.broken = true;
	await assert.rejects(names.lookup("other.example"), { code: "EAGAIN" });
});

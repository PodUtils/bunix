// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { mock, test } from "node:test";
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
	assert.equal(new Set(got).size, 2);
	assert.ok(got.every((a) => a.startsWith("198.18.")), got.join(" "));
	assert.deepEqual(names.real(got[0]!), { host: "2001:db8::1", others: ["2001:db8::2"] });
});

test("a missing name is ENOTFOUND, a failure is not", async () => {
	const memory = new Memory(), names = new Names(memory);
	await assert.rejects(names.lookup("no.example"), { code: "ENOTFOUND" });
	await assert.rejects(names.lookup("no.example"), { code: "ENOTFOUND" });
	assert.equal(memory.asked.length, 1);
	memory.broken = true;
	await assert.rejects(names.lookup("other.example"), { code: "EAGAIN" });
});

test("an address that a restored machine still has never means another host", async () => {
	const memory = new Memory(), first = new Names(memory);
	for (const [n, six] of [["a.example", "2001:db8::a"], ["b.example", "2001:db8::b"]] as const) {
		memory.names[n] = { addresses: [], ttl: 1 };
		memory.names[`${n}/6`] = { addresses: [six], ttl: 60 };
	}
	const [old] = await first.lookup("a.example");
	// The page starts again, and the guest goes on from its saved memory.
	const second = new Names(memory);
	await second.lookup("b.example");
	assert.throws(() => second.real(old!), { code: "ECONNREFUSED" });
	assert.deepEqual(await second.lookup("a.example"), [old]);
	assert.equal(second.real(old!).host, "2001:db8::a");
});

test("a name of a rule goes to its way as it is, also when only that way knows it", async () => {
	const memory = new Memory(), names = new Names(memory);
	memory.names["x.example/4"] = { addresses: ["192.0.2.1"], ttl: 300 };
	assert.deepEqual(await names.lookup("x.example"), ["192.0.2.1"]);
	// The user makes a rule: the old answer does not hold for it.
	Object.assign(memory, { named: (n: string) => n.endsWith("example") });
	memory.broken = true;
	for (const name of ["x.example", "inside.corp.example"]) assert.equal(names.real((await names.lookup(name))[0]!).host, name);
	assert.deepEqual(memory.asked, ["x.example/4"], "no question leaves the page for such a name");
});

test("an address of two names offers no address of the other one", async () => {
	const memory = new Memory(), names = new Names(memory);
	memory.names["a.example/4"] = { addresses: ["192.0.2.1", "192.0.2.2"], ttl: 60 };
	memory.names["b.example/4"] = { addresses: ["192.0.2.1", "192.0.2.3"], ttl: 60 };
	await names.lookup("a.example");
	await names.lookup("b.example");
	assert.deepEqual(names.real("192.0.2.1").others, []);
	assert.deepEqual(names.real("192.0.2.2").others, ["192.0.2.1"]);
});

test("a name whose addresses change keeps its new ones as others", async () => {
	const memory = new Memory(), names = new Names(memory);
	memory.names["a.example/4"] = { addresses: ["192.0.2.1", "192.0.2.2"], ttl: 5 };
	await names.lookup("a.example");
	memory.names["a.example/4"] = { addresses: ["192.0.2.1", "192.0.2.3"], ttl: 5 };
	mock.timers.enable({ apis: ["Date"], now: Date.now() + 6000 });
	await names.lookup("a.example");
	mock.timers.reset();
	assert.deepEqual(names.real("192.0.2.1").others, ["192.0.2.3"]);
});

test("a real address in the range of the stand-ins gets one itself", async () => {
	const memory = new Memory(), names = new Names(memory);
	memory.names["odd.example/4"] = { addresses: ["198.18.7.7", "198.19.7.7"], ttl: 60 };
	const got = await names.lookup("odd.example");
	assert.deepEqual(got.map((a) => names.real(a).host), ["198.18.7.7", "198.19.7.7"]);
	assert.ok(got.every((a) => a.startsWith("198.18.") && a !== "198.18.7.7"));
});

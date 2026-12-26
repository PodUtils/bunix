// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { addresses, question } from "../src/dns.ts";
import { doh } from "../src/doh.ts";

const hex = (s: string) => Uint8Array.from(Buffer.from(s.replace(/\s/g, ""), "hex"));
/** The question for `a.example`, as RFC 1035 writes it. */
const ASKED = "0161 07 6578616d706c65 00 0001 0001";

test("a question", () => {
	assert.equal(Buffer.from(question("a.example.", 4)).toString("hex"), `0000 0100 0001 0000 0000 0000 ${ASKED}`.replace(/\s/g, ""));
	assert.equal(question("a.example", 6).at(-3), 28);
	assert.throws(() => question("a..example", 4), { code: "ENOTFOUND" });
	assert.throws(() => question(`${"x".repeat(64)}.example`, 4), { code: "ENOTFOUND" });
});

test("an answer: a CNAME, two addresses, the least time to live", () => {
	const m = hex(`0000 8180 0001 0003 0000 0000 ${ASKED}
		c00c 0005 0001 00000e10 0004 0162 c00e
		0162 c00e 0001 0001 0000001e 0004 c0000201
		0162 c00e 0001 0001 0000003c 0004 c0000202`);
	assert.deepEqual(addresses(m, 4), { addresses: ["192.0.2.1", "192.0.2.2"], ttl: 30 });
	assert.deepEqual(addresses(m, 6).addresses, []);
	for (let n = 0; n < m.length; n++) assert.throws(() => addresses(m.subarray(0, n), 4), { code: "EAGAIN" }, `${n} bytes`);
});

test("IPv6, a missing name and a failure of the resolver", () => {
	const six = hex(`0000 8180 0001 0001 0000 0000 ${ASKED.replace(/0001 0001$/, "001c 0001")}
		c00c 001c 0001 0000003c 0010 20010db8000000000000000000000001`);
	assert.deepEqual(addresses(six, 6).addresses, ["2001:db8:0:0:0:0:0:1"]);
	assert.throws(() => addresses(hex(`0000 8183 0001 0000 0000 0000 ${ASKED}`), 4), { code: "ENOTFOUND" });
	assert.throws(() => addresses(hex(`0000 8182 0001 0000 0000 0000 ${ASKED}`), 4), { code: "EAGAIN" });
});

test("over HTTPS: the next server when one fails, and that one first from then on", async () => {
	const asked: string[] = [], answer = hex(`0000 8180 0001 0001 0000 0000 ${ASKED} c00c 0001 0001 0000003c 0004 c0000201`);
	const resolve = doh({
		servers: ["https://one.example/q", "https://two.example/q"],
		fetch: async (url) => {
			asked.push(new URL(String(url)).host);
			if (String(url).includes("one.example")) throw new TypeError("Failed to fetch");
			assert.equal(Buffer.from(new URL(String(url)).searchParams.get("dns")!, "base64url").toString("hex"), Buffer.from(question("a.example", 4)).toString("hex"));
			return new Response(answer);
		},
	});
	assert.deepEqual((await resolve("a.example", 4)).addresses, ["192.0.2.1"]);
	await resolve("a.example", 4);
	assert.deepEqual(asked, ["one.example", "two.example", "two.example"]);
	const gone = doh({ servers: ["https://one.example/q"], fetch: async () => new Response(null, { status: 503 }) });
	await assert.rejects(gone("a.example", 4), { code: "EAGAIN" });
	const missing = doh({ servers: ["https://a.example/", "https://b.example/"], fetch: async () => new Response(hex(`0000 8183 0001 0000 0000 0000 ${ASKED}`)) });
	await assert.rejects(missing("a.example", 4), { code: "ENOTFOUND" });
});

test("retiring a resolver cancels a reply whose body is still arriving", async () => {
	const card = new AbortController();
	const reading = Promise.withResolvers<void>();
	let attempts = 0;
	const lookup = doh({
		signal: card.signal,
		fetch: async (_url, init) => {
			attempts++;
			const signal = init!.signal!;
			return new Response(new ReadableStream({
				pull(controller) {
					reading.resolve();
					signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
				},
			}));
		},
	});
	const reason = new Error("card closed");
	const ended = assert.rejects(lookup("a.example", 4), err => err === reason);
	await reading.promise;
	card.abort(reason);
	await ended;
	assert.equal(attempts, 1);
});

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { directFetch } from "../src/direct.ts";
import type { NetBackend } from "../src/unkernel.ts";
import { Guest } from "./memory.ts";

const quiet = () => ({ write() {}, pause() {}, resume() {}, end() {}, destroy() {}, buffered: 0 });
const sources = { "files.invalid": "https://mirror.invalid" };
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

test("replacing a road while a fallback looks up its destination cancels the queued write", async () => {
	const lookup = Promise.withResolvers<string[]>();
	let dials = 0;
	const inner: NetBackend = { lookup: () => lookup.promise, connect: () => { dials++; return quiet(); } };
	const net = directFetch(inner, sources);
	const [host] = await net.lookup("files.invalid"), guest = new Guest();
	const conn = net.connect({ host: host!, port: 443 }, guest);
	conn.write(Uint8Array.of(1));
	net.close!();
	lookup.resolve(["192.0.2.1"]);
	await flush();
	assert.deepEqual({ dials, events: guest.log, buffered: conn.buffered }, { dials: 0, events: ["error"], buffered: 0 });
});

test("a stalled fetch releases its reader and sends one reset after sleep", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
	let signal: AbortSignal | undefined;
	const inner: NetBackend = { lookup: async () => [], connect: quiet };
	const net = directFetch(inner, sources, { fetch: async (_url, options) => {
		signal = options?.signal ?? undefined;
		return new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(Uint8Array.of(65)); } }));
	} });
	t.after(() => net.close?.());
	const [host] = await net.lookup("files.invalid"), guest = new Guest();
	const conn = net.connect({ host: host!, port: 80 }, guest);
	conn.write(Buffer.from("GET /file HTTP/1.1\r\nHost: files.invalid\r\n\r\n"));
	await flush();
	assert.ok(guest.bytes > 0);
	t.mock.timers.tick(24 * 60 * 60 * 1000);
	await flush();
	assert.equal(signal?.aborted, true);
	assert.deepEqual(guest.log, ["connect", "error"]);
	assert.equal(conn.buffered, 0);
});

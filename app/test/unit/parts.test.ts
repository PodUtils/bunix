// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { listen, siteServer } from "../../serve.ts";
import { PartsFile, partName } from "../../src/parts.ts";
import type { Parts } from "../../src/site.ts";

const PART = 1 << 16, SIZE = 5 * PART + 1234, data = new Uint8Array(SIZE).map((_, i) => (i * 7 + (i >> 8)) & 255);
const parts: Parts = { dir: "i/abc", size: SIZE, part: PART, sha256: "0".repeat(64) };
const root = mkdtempSync(join(tmpdir(), "parts-"));
const servers: Server[] = [];
let ranges = "", plain = "", asked: string[] = [];

before(async () => {
	mkdirSync(join(root, parts.dir), { recursive: true });
	for (let i = 0; i * PART < SIZE; i++) writeFileSync(join(root, parts.dir, partName(i)), data.subarray(i * PART, (i + 1) * PART));
	const start = async (o: object) => {
		const s = siteServer(root, { ...o, first: (req, _res, path) => { asked.push(`${path.split("/").at(-1)} ${req.headers.range ?? "all"}`); return false; } });
		servers.push(s);
		return `http://127.0.0.1:${await listen(s)}/`;
	};
	ranges = await start({});
	plain = await start({ ranges: false });
});
after(() => {
	for (const s of servers) s.close(), s.closeAllConnections();
	rmSync(root, { recursive: true });
});

const read = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer());
const same = (got: Uint8Array, from: number, to: number) => assert.ok(Buffer.from(got).equals(Buffer.from(data.subarray(from, to))), `${from} to ${to}: ${got.length} bytes`);

test("each range is right, with and without a host that knows ranges", async () => {
	for (const base of [ranges, plain]) {
		const f = new PartsFile(parts, base);
		for (const [from, to] of [[0, 10], [0, PART], [PART - 5, PART + 5], [3 * PART + 1, SIZE], [0, SIZE], [SIZE - 1, SIZE], [PART, 3 * PART]] as const) same(await read(f.read(from, to)), from, to);
	}
});

test("only the parts of the range are fetched, and only its bytes", async () => {
	asked = [];
	await read(new PartsFile(parts, ranges).read(PART + 100, PART + 200));
	assert.deepEqual(asked, ["0001 bytes=100-199"]);
});

test("fetch() answers as a server with one file", async () => {
	const f = new PartsFile(parts, ranges);
	asked = [];
	const probe = await f.fetch("x", { headers: { range: "bytes=0-0" } });
	assert.equal(probe.status, 206);
	assert.equal(probe.headers.get("content-range"), `bytes 0-0/${SIZE}`);
	assert.equal(asked.length, 0, "the size needs no request");
	const r = await f.fetch("x", { headers: { range: `bytes=${2 * PART - 8}-${SIZE + 100}` } });
	assert.equal(r.headers.get("content-range"), `bytes ${2 * PART - 8}-${SIZE - 1}/${SIZE}`);
	same(new Uint8Array(await r.arrayBuffer()), 2 * PART - 8, SIZE);
});

test("all() goes on after a break of the connection", async () => {
	let n = 0;
	const broken: typeof fetch = async (u, o) => {
		const r = await fetch(u, o);
		if (++n > 2) return r;
		const some = new Uint8Array(await r.arrayBuffer()).slice(0, 1000 * n);
		let sent = false;
		return new Response(new ReadableStream({ pull(c) { if (sent) c.error(new TypeError("network error")); else c.enqueue(some); sent = true; } }), { status: r.status, headers: r.headers });
	};
	same(await read(new PartsFile(parts, ranges, broken).all()), 0, SIZE);
	assert.ok(n > 6);
});

test("a missing or a short part is an error, not wrong bytes", async () => {
	await assert.rejects(read(new PartsFile({ ...parts, dir: "i/none" }, ranges).read(0, 10)), /HTTP 404/);
	writeFileSync(join(root, parts.dir, "0002"), data.subarray(0, 100));
	await assert.rejects(read(new PartsFile(parts, plain).read(0, SIZE)), /shorter/);
	writeFileSync(join(root, parts.dir, "0002"), data.subarray(2 * PART, 3 * PART));
	// A host that gives its start page for each address.
	const page: typeof fetch = async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
	await assert.rejects(read(new PartsFile(parts, ranges, page).read(0, 10)));
});

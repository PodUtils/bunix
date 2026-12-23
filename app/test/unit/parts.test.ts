// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { listen, siteServer } from "../../serve.ts";
import { PartsFile, type Pieces } from "../../src/parts.ts";
import { contentPath, pieceName } from "../../src/release.ts";

const CHUNK = 1 << 18, PIECE = 2 * CHUNK, SIZE = 6 * PIECE + CHUNK + 1234, data = new Uint8Array(SIZE).map((_, i) => (i * 7 + (i >> 8) + (i >> 17)) & 255);
const hashes: Buffer[] = [];
for (let i = 0; i < SIZE; i += CHUNK) hashes.push(createHash("sha256").update(data.subarray(i, i + CHUNK)).digest().subarray(0, 16));
const file: Pieces = { digest: "ab".repeat(32), bytes: SIZE, piece: PIECE, chunks: Buffer.concat(hashes).toString("base64") };
const root = mkdtempSync(join(tmpdir(), "parts-"));
let server: Server, site = "", asked: string[] = [];

before(async () => {
	// Three places with the same files. One test damages those in "bad".
	for (const place of ["", "bad", "other"]) {
		mkdirSync(join(root, place, "c", file.digest), { recursive: true });
		for (let i = 0; i * PIECE < SIZE; i++) {
			writeFileSync(join(root, place, contentPath(file.digest, pieceName(i, PIECE))), data.subarray(i * PIECE, (i + 1) * PIECE));
		}
	}
	server = siteServer(root, { first: (req, _res, path) => { asked.push(`${path.split("/").at(-1)} ${req.headers.range ?? "all"}`); return false; } });
	site = `http://127.0.0.1:${await listen(server)}/`;
});
beforeEach(() => void (asked = []));
after(() => {
	server.close();
	server.closeAllConnections();
	rmSync(root, { recursive: true });
});

const read = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer());
const same = (got: Uint8Array, from: number, to: number) => assert.ok(Buffer.from(got).equals(Buffer.from(data.subarray(from, to))), `${from} to ${to}: ${got.length} bytes`);
/** A fetch() whose answers `change` can change. */
const change = (fn: (b: Uint8Array<ArrayBuffer>, n: number, url: string) => Uint8Array<ArrayBuffer>): typeof fetch => {
	let n = 0;
	return async (u, o) => {
		const r = await fetch(u, o);
		return new Response(fn(new Uint8Array(await r.arrayBuffer()), ++n, String(u)), { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "" } });
	};
};

test("the image cache gets whole pieces, and asks for no ranges", async () => {
	const f = new PartsFile(file, [site]);
	for (const i of [0, 3, 6]) same(await read(await f.pieces(i * PIECE, Math.min(SIZE, (i + 1) * PIECE))), i * PIECE, Math.min(SIZE, (i + 1) * PIECE));
	assert.deepEqual(asked, ["512k-0000 all", "512k-0003 all", "512k-0006 all"]);
	await assert.rejects(f.pieces(CHUNK, PIECE), { code: "state" });
});

test("another place is asked when the first one does not have the file, and then first", async () => {
	const f = new PartsFile(file, [`${site}not-here/`, site]);
	same(await read(await f.pieces(0, PIECE)), 0, PIECE);
	asked = [];
	same(await read(await f.pieces(PIECE, 2 * PIECE)), PIECE, 2 * PIECE);
	assert.equal(asked.length, 1);
});

test("the size of the pieces is in the address, so a new cut never meets an old copy", () => {
	assert.notEqual(pieceName(3, 1 << 20), pieceName(3, 1 << 24));
});

test("all() goes on after a break of the connection, and gives each byte once", async () => {
	let bytes = 0;
	const broken = [1, 3, 5].map((i) => pieceName(i, PIECE));
	const pending = new Set(broken);
	const f = new PartsFile(file, [site], change((body, _, url) => {
		const name = new URL(url).pathname.split("/").at(-1)!;
		return pending.delete(name) ? body.slice(0, CHUNK + 1000) : body;
	}));
	f.onBytes = (n) => void (bytes += n);
	same(await read(f.all()), 0, SIZE);
	assert.equal(bytes, SIZE);
	assert.equal(pending.size, 0);
	for (const name of broken) assert.equal(asked.filter((request) => request === name + " all").length, 2);
	assert.ok(asked.length >= 10);
});

test("all() gives no wrong byte: it asks again, and the other place first", async () => {
	const bad = (b: Uint8Array<ArrayBuffer>, _: number, url: string) => {
		if (url.includes("/bad/") && b.length > CHUNK) b[CHUNK + 5]! ^= 1;
		return b;
	};
	same(await read(new PartsFile(file, [`${site}bad/`, site], change(bad)).all()), 0, SIZE);
	await assert.rejects(read(new PartsFile(file, [`${site}bad/`], change(bad)).all(1)), { code: "content-damaged" });
});

test("a missing or a short piece is an error, not wrong bytes", async () => {
	await assert.rejects(read(new PartsFile({ ...file, digest: "cd".repeat(32) }, [site]).all()), { code: "content-missing" });
	await assert.rejects(read(new PartsFile({ ...file, chunks: undefined }, [site], change((b) => b.slice(0, b.length - 1))).all(1)), { code: "content-offline" });
	// A host that gives its start page for each address.
	const page: typeof fetch = async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
	await assert.rejects(read(new PartsFile(file, [site], page).all()), { code: "content-missing" });
});

test("a place with a fault for one piece is left at once, and the other place gives the rest", async () => {
	const wrong: Record<string, (r: Response, b: Uint8Array<ArrayBuffer>) => Response | Promise<Response>> = {
		"500": () => new Response("no", { status: 500 }),
		"404": () => new Response("no", { status: 404 }),
		"a page of text": () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }),
		"a cut body": (_, b) => new Response(b.slice(0, CHUNK + 5000)),
		"wrong bytes": (_, b) => { b[CHUNK + 9]! ^= 1; return new Response(b); },
		"an error in the body": (_, b) => new Response(new ReadableStream({ start(c) { c.enqueue(b.slice(0, CHUNK + 1)); }, pull(c) { c.error(new TypeError("network error")); } })),
		"silence in the body": (_, b) => new Response(new ReadableStream({ start(c) { c.enqueue(b.slice(0, CHUNK + 1)); } })),
		"no answer": () => new Promise(() => {}),
	};
	for (const [what, answer] of Object.entries(wrong)) for (const way of ["pieces", "all"]) {
		const urls: string[] = [], f = new PartsFile(file, [site, `${site}bad/`], async (u, o) => {
			urls.push(String(u));
			const r = await fetch(u, o);
			// The first request for piece 2 has the fault.
			return String(u).endsWith("-0002") && urls.filter((x) => x.endsWith("-0002")).length === 1 ? answer(r, new Uint8Array(await r.arrayBuffer())) : r;
		}, 600);
		let bytes = 0;
		f.onBytes = (n) => void (bytes += n);
		const t0 = performance.now();
		if (way === "all") {
			same(await read(f.all()), 0, SIZE);
			assert.equal(bytes, SIZE, what);
		} else for (const i of [1, 2, 3]) same(await read(await f.pieces(i * PIECE, (i + 1) * PIECE)), i * PIECE, (i + 1) * PIECE);
		assert.equal(urls.filter((u) => u.endsWith("-0002")).length, 2, `${what}: asked one time more`);
		assert.ok(performance.now() - t0 < 3000, `${what}: at once`);
	}
});

test("a reader with its own buffer gets the same bytes", async () => {
	const r = (await new PartsFile(file, [site]).pieces(6 * PIECE, SIZE)).getReader({ mode: "byob" }), out: Uint8Array[] = [];
	for (let buf = new Uint8Array(10_000); ;) {
		const { value, done } = await r.read(buf);
		if (done) break;
		out.push(value.slice());
		buf = new Uint8Array(value.buffer);
	}
	same(new Uint8Array(Buffer.concat(out)), 6 * PIECE, SIZE);
});

test("a place that sends a byte now and then is left for another one, and a slow line gets more time", async (t) => {
	let elapsed = 0;
	t.mock.timers.enable({ apis: ["setTimeout"] });
	t.mock.method(performance, "now", () => elapsed);
	/** Sends `n` bytes each 10 ms. */
	const slow = (b: Uint8Array<ArrayBuffer>, n: number, signal?: AbortSignal | null) => {
		let at = 0;
		return new Response(new ReadableStream({ async pull(c) {
			// Advance both clocks by one delivery interval.
			await new Promise<void>((r) => setImmediate(r));
			elapsed += 10;
			t.mock.timers.tick(10);
			if (signal?.aborted) return c.error(new Error("aborted"));
			if (at >= b.length) return c.close();
			c.enqueue(b.slice(at, at += n));
		} }));
	};
	const urls: string[] = [], one = new PartsFile(file, [site, `${site}other/`], async (u, o) => {
		urls.push(String(u));
		const bytes = data.subarray(0, PIECE);
		return String(u).includes("/other/") ? new Response(bytes) : slow(bytes, 1, o?.signal);
	}, 200, 300);
	const t0 = performance.now();
	same(await read(await one.pieces(0, PIECE)), 0, PIECE);
	assert.ok(performance.now() - t0 < 1500);
	assert.deepEqual(urls.map((u) => u.includes("/other/")), [false, true]);

	// All places are slow: about 520 ms for a chunk, and 300 ms are too short.
	let n = 0;
	const both = new PartsFile(file, [site], async (_u, o) => (n++, slow(data.subarray(0, PIECE), 5000, o?.signal)), 200, 300);
	await assert.rejects(read(await both.pieces(0, PIECE)), { code: "content-offline" });
	for (let i = 0; i < 3 && n < 5; i++) if (await both.pieces(0, PIECE).then(read).then((b) => (same(b, 0, PIECE), true), () => false)) return;
	assert.fail("a slow line never gets a piece");
});

test("a request that is given up ends, and one that was made early belongs to its place", async () => {
	const alive = new Set<string>(), asked: string[] = [];
	const f = (bad: (u: string) => Promise<Response> | null) => async (u: string | URL | Request, o?: RequestInit) => {
		const url = String(u);
		asked.push(url.slice(site.length));
		alive.add(url);
		o?.signal?.addEventListener("abort", () => alive.delete(url));
		return bad(url) ?? fetch(url);
	};
	const hangs = new PartsFile(file, [site, `${site}other/`], f((u) => (u.includes("/other/") ? null : new Promise(() => {}))), 300);
	same(await read(await hangs.pieces(0, PIECE)), 0, PIECE);
	assert.deepEqual([...alive], []);

	// The first place has nothing. Each piece is asked there at most one time, and the other place gives it.
	asked.length = 0;
	const none = new PartsFile(file, [site, `${site}other/`], f((u) => (u.includes("/other/") ? null : Promise.resolve(new Response("", { status: 404 })))), 500);
	same(await read(none.all(0)), 0, SIZE);
	assert.equal(new Set(asked).size, asked.length, asked.join("\n"));
	assert.deepEqual([...alive], []);
});

test("a piece that was asked for early is still whole when the garbage collector ran", async () => {
	setFlagsFromString("--expose-gc");
	const gc = runInNewContext("gc") as () => void, r = new PartsFile(file, [site]).all(0).getReader(), out: Uint8Array[] = [];
	for (;;) {
		const { value, done } = await r.read();
		if (done) break;
		out.push(value);
		for (let i = 0; i < 2; i++) {
			await new Promise((f) => setTimeout(f, 20));
			gc();
		}
	}
	same(new Uint8Array(Buffer.concat(out)), 0, SIZE);
});

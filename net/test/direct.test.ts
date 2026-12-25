// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { directFetch, OPEN_HOSTS } from "../src/direct.ts";
import { headEnd, parseHead } from "../src/http.ts";
import type { NetBackend, NetConnectionEvents } from "../src/unkernel.ts";
import { Guest, ticks } from "./memory.ts";

const enc = new TextEncoder();

/** An inner backend that keeps what it gets. */
function inner() {
	const seen: { addr: string; text: string; ev: NetConnectionEvents }[] = [];
	const backend: NetBackend = {
		lookup: (name) => Promise.resolve([name === "pkg.example" ? "192.0.2.5" : "192.0.2.6"]),
		connect(addr, ev) {
			const one = { addr: `${addr.host}:${addr.port}`, text: "", ev };
			seen.push(one);
			queueMicrotask(() => ev.onConnect());
			return { write: (b) => { one.text += Buffer.from(b).toString("latin1"); }, end() {}, destroy() {}, pause() {}, resume() {}, buffered: 0 };
		},
	};
	return { backend, seen };
}

/** Undo chunks. */
function unchunk(text: string): string {
	let out = "", at = 0;
	for (;;) {
		const eol = text.indexOf("\r\n", at), n = parseInt(text.slice(at, eol), 16);
		if (!n) return out;
		out += text.slice(eol + 2, eol + 2 + n);
		at = eol + 4 + n;
	}
}

const sources = { "pkg.example": ["https://one.example/p/", "https://two.example"] };
const get = (path: string, more = "") => enc.encode(`GET ${path} HTTP/1.1\r\nHost: pkg.example\r\n${more}\r\n`);

test("a request goes out with fetch, and the connection stays open", async () => {
	const { backend, seen } = inner(), asked: string[] = [];
	const net = directFetch(backend, sources, { fetch: async (url, init) => { asked.push(`${url} ${init!.cache}`); return new Response(`body of ${url}`); } });
	const [ip] = await net.lookup("PKG.example.");
	const guest = new Guest(), conn = net.connect({ host: ip!, port: 80 }, guest);
	conn.write(get("/a.apk"));
	conn.write(get("/dists/x/InRelease", "Connection: close\r\n"));
	await guest.until(() => guest.log.includes("close"));
	assert.deepEqual(asked, ["https://one.example/p/a.apk default", "https://one.example/p/dists/x/InRelease no-cache"]);
	const [first, second] = guest.text.split("HTTP/1.1 200").slice(1);
	assert.equal(unchunk(first!.split("\r\n\r\n").slice(1).join("\r\n\r\n")), "body of https://one.example/p/a.apk");
	assert.equal(unchunk(second!.split("\r\n\r\n").slice(1).join("\r\n\r\n")), "body of https://one.example/p/dists/x/InRelease");
	assert.equal(seen.length, 0);
	assert.equal(net.direct.requests, 2);
});

test("the second source, then the real host, with each byte of the guest", async () => {
	const { backend, seen } = inner(), asked: string[] = [];
	let works = "https://two.example";
	const net = directFetch(backend, sources, {
		fetch: async (url) => {
			asked.push(String(url));
			if (!String(url).startsWith(works)) throw new TypeError("Failed to fetch");
			return new Response("ok");
		},
	});
	const [ip] = await net.lookup("pkg.example");
	const a = new Guest(), ca = net.connect({ host: ip!, port: 80 }, a);
	ca.write(get("/x", "Connection: close\r\n"));
	await a.until(() => a.log.includes("close"));
	assert.equal(asked.length, 2);
	works = "none";
	const b = new Guest(), cb = net.connect({ host: ip!, port: 80 }, b);
	cb.write(get("/y"));
	cb.write(get("/z"));
	await b.until(() => seen.length === 1);
	assert.equal(seen[0]!.addr, "192.0.2.5:80");
	assert.equal(seen[0]!.text, Buffer.from(get("/y")).toString() + Buffer.from(get("/z")).toString());
	assert.equal(net.direct.fallbacks, 1);
	// Both sources rest now: the next connection does not try them.
	const n = asked.length;
	net.connect({ host: ip!, port: 80 }, new Guest()).write(get("/w"));
	await ticks(5);
	assert.equal(asked.length, n);
	assert.equal(seen.length, 2);
});

test("a request with a body, a secret or another port goes to the real host", async () => {
	const { backend, seen } = inner();
	const net = directFetch(backend, sources, { fetch: async () => { throw new Error("must not run"); } });
	const [ip] = await net.lookup("pkg.example");
	net.connect({ host: ip!, port: 80 }, new Guest()).write(enc.encode("POST /u HTTP/1.1\r\nHost: pkg.example\r\nContent-Length: 3\r\n\r\nabc"));
	net.connect({ host: ip!, port: 80 }, new Guest()).write(get("/s", "Authorization: Basic eA==\r\n"));
	net.connect({ host: ip!, port: 443 }, new Guest()).write(enc.encode("\x16\x03\x01"));
	net.connect({ host: "192.0.2.77", port: 80 }, new Guest());
	await ticks(5);
	assert.deepEqual(seen.map((s) => s.addr).sort(), ["192.0.2.5:443", "192.0.2.5:80", "192.0.2.5:80", "192.0.2.77:80"]);
	assert.ok(seen.some((s) => s.text.endsWith("abc")));
});

test("a body that stops in the middle goes on from its offset", async () => {
	const { backend } = inner(), all = Buffer.alloc(100_000, "0123456789"), ranges: (string | null)[] = [];
	const net = directFetch(backend, sources, {
		fetch: async (_url, init) => {
			const range = new Headers(init!.headers).get("range");
			ranges.push(range);
			const from = range ? Number(/\d+/.exec(range)![0]) : 0;
			let n = 0;
			const body = new ReadableStream({
				pull(c) {
					if (!range && n === 3) return c.error(new TypeError("network error"));
					const part = all.subarray(from + n * 10_000, from + ++n * 10_000);
					if (part.length) c.enqueue(new Uint8Array(part)); else c.close();
				},
			});
			const headers = new Headers({ "content-length": String(all.length - from), etag: '"1"' });
			if (range) headers.set("content-range", `bytes ${from}-${all.length - 1}/${all.length}`);
			return new Response(body, { status: range ? 206 : 200, headers });
		},
	});
	const [ip] = await net.lookup("pkg.example"), guest = new Guest();
	net.connect({ host: ip!, port: 80 }, guest).write(get("/big.apk", "Connection: close\r\n"));
	await guest.until(() => guest.log.includes("close"));
	assert.deepEqual(ranges, [null, "bytes=30000-"]);
	assert.equal(unchunk(guest.text.slice(guest.text.indexOf("\r\n\r\n") + 4)), all.toString());
});

test("a paused guest stops the body", async () => {
	const { backend } = inner();
	let pulled = 0;
	const net = directFetch(backend, sources, {
		fetch: async () => new Response(new ReadableStream({ pull(c) { if (++pulled > 1000) c.close(); else c.enqueue(new Uint8Array(65536)); } }, { highWaterMark: 1 })),
	});
	const [ip] = await net.lookup("pkg.example"), guest = new Guest();
	const conn = net.connect({ host: ip!, port: 80 }, guest);
	guest.onData = (d) => { guest.bytes += d.length; if (guest.bytes > 300_000 && guest.bytes < 400_000) conn.pause(); };
	conn.write(get("/endless"));
	await ticks(50);
	assert.ok(pulled < 20, `${pulled} parts pulled`);
	guest.onData = (d) => {
		guest.bytes += d.length;
		if (guest.bytes > 65536 * 1000) guest.onEnd();
	};
	conn.resume();
	await guest.until(() => guest.bytes > 65536 * 1000);
	conn.destroy();
});

test("the head of a request", () => {
	assert.equal(headEnd(enc.encode("GET / HTTP/1.0\n\nrest")), 16);
	assert.equal(headEnd(enc.encode("GET / HTTP/1.0\r\nA: b\r\n")), -1);
	assert.equal(parseHead(enc.encode("\x16\x03\x01")), null);
	const r = parseHead(enc.encode("GET http://a.example/x HTTP/1.1\r\nHost: A.example:80\r\nRange: bytes=5-\r\n\r\n"))!;
	assert.deepEqual([r.path, r.host, r.range, r.simple, r.close], ["/x", "a.example", "bytes=5-", true, false]);
	assert.equal(parseHead(enc.encode("GET /x HTTP/1.1\r\nRange: bytes=5-\r\nIf-Range: \"a\"\r\n\r\n"))!.range, null);
});

/** A source whose first answer stops after 30000 bytes; `now` changes the file in between. */
async function stopped(first: Record<string, string>, now: Record<string, string>, path = "/big.deb", urls = ["", ""]) {
	const { backend } = inner(), lines: string[] = [];
	const net = directFetch(backend, sources, {
		log: (l) => lines.push(l),
		fetch: async (_url, init) => {
			const range = new Headers(init!.headers).get("range"), from = range ? 30_000 : 0;
			let n = 0;
			const body = new ReadableStream({
				pull(c) {
					if (!range && n === 3) return c.error(new TypeError("network error"));
					if (from + n * 10_000 >= 60_000) return c.close();
					n++;
					c.enqueue(new Uint8Array(10_000).fill(range ? 66 : 65));
				},
			});
			const headers = { "content-length": String(60_000 - from), ...(range ? { "content-range": `bytes ${from}-59999/60000`, ...now } : first) };
			const response = new Response(body, { status: range ? 206 : 200, headers });
			return Object.defineProperty(response, "url", { value: urls[range ? 1 : 0] });
		},
	});
	const [ip] = await net.lookup("pkg.example"), guest = new Guest();
	net.connect({ host: ip!, port: 80 }, guest).write(get(path, "Connection: close\r\n"));
	await guest.until(() => guest.log.includes("close") || guest.error !== null);
	return { guest, lines };
}

test("a file that changed during a stop does not become a mix of two files", async () => {
	const old = "Wed, 01 Jan 2025 00:00:00 GMT";
	for (const [first, now] of [
		[{ etag: '"1"' }, { etag: '"2"' }], [{ etag: 'W/"1"' }, { etag: 'W/"1"' }], [{}, {}],
		[{ "last-modified": old }, { "last-modified": "Thu, 02 Jan 2025 00:00:00 GMT" }],
	] as Record<string, string>[][]) {
		const { guest } = await stopped(first!, now!);
		assert.ok(guest.error, JSON.stringify([first, now]));
		assert.ok(!guest.text.endsWith("0\r\n\r\n"));
	}
	for (const same of [{ etag: '"1"' }, { "last-modified": old, date: "Wed, 01 Jan 2025 00:02:00 GMT" }] as Record<string, string>[]) {
		const { guest } = await stopped(same, same);
		assert.deepEqual([guest.error, unchunk(guest.text.slice(guest.text.indexOf("\r\n\r\n") + 4)).length], [null, 60_000]);
	}
});

test("no line of the log has the path of a request, which can hold a token", async () => {
	const { lines } = await stopped({}, {}, "/t/SECRET/big.deb?sig=SECRET");
	assert.ok(lines.length > 0);
	assert.ok(!lines.join("\n").includes("SECRET"), lines.join("\n"));
});

test("requests that wait for their answer count as not sent", async () => {
	const { backend } = inner();
	const net = directFetch(backend, sources, { fetch: () => new Promise(() => {}) });
	const [ip] = await net.lookup("pkg.example"), conn = net.connect({ host: ip!, port: 80 }, new Guest());
	const one = get("/a.deb");
	for (let i = 0; i < 100; i++) conn.write(one);
	assert.ok(conn.buffered >= 90 * one.length, String(conn.buffered));
	conn.destroy();
});

test("a body that is short, encoded or of another range has no good end", async () => {
	const same = { etag: '"1"' };
	for (const now of [{ ...same, "content-range": "bytes 30000-59999/70000" }, { ...same, "content-encoding": "gzip" }, { etag: 'W/"2"', "last-modified": "Wed, 01 Jan 2025 00:00:00 GMT" }] as Record<string, string>[]) {
		const first = now.etag === '"1"' ? same : { etag: 'W/"1"', "last-modified": now["last-modified"]! };
		const { guest } = await stopped(first, now);
		assert.ok(guest.error, JSON.stringify(now));
	}
	const { backend } = inner(), net = directFetch(backend, sources, { fetch: async () => new Response("abc", { headers: { "content-length": "6" } }) });
	const [ip] = await net.lookup("pkg.example"), guest = new Guest();
	net.connect({ host: ip!, port: 80 }, guest).write(get("/x.deb"));
	await ticks(5);
	assert.ok(guest.error && !guest.text.endsWith("0\r\n\r\n"), guest.log.join(" "));
	// The next request takes the real host, whose bytes come as they are.
	assert.equal(net.connect({ host: ip!, port: 80 }, new Guest()).buffered, 0);
});

test("a request counts as not sent until its answer comes", async () => {
	const { backend } = inner(), one = get("/a.deb");
	let answer!: (r: Response) => void;
	const net = directFetch(backend, sources, { fetch: () => new Promise((r) => { answer = r; }) });
	const [ip] = await net.lookup("pkg.example"), guest = new Guest(), conn = net.connect({ host: ip!, port: 80 }, guest);
	conn.write(one);
	await ticks();
	assert.deepEqual([conn.buffered, guest.drains], [one.length, 0]);
	answer(new Response("ok"));
	await ticks();
	assert.deepEqual([conn.buffered, guest.drains], [0, 1]);
});

test("the hosts of the list have an address each, whatever their order", async () => {
	const { backend } = inner(), names = Object.keys(OPEN_HOSTS), ips = async (list: string[]) => {
		const net = directFetch(backend, Object.fromEntries(list.map((n) => [n, OPEN_HOSTS[n]!])));
		return Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await net.lookup(n))[0]!])));
	};
	assert.deepEqual(await ips(names), await ips([...names].reverse()));
});

test("the length counts for the package alone, and a query does not hide one", async () => {
	const { backend } = inner(), of = async (path: string, status: number) => {
		const net = directFetch(backend, sources, { fetch: async () => new Response("abc", { status, headers: { "content-length": "6" } }) });
		const [ip] = await net.lookup("pkg.example"), guest = new Guest();
		net.connect({ host: ip!, port: 80 }, guest).write(get(path));
		await ticks(5);
		return guest.error === null;
	};
	// A page of an error can come compressed, with the length of what was sent.
	assert.deepEqual([await of("/x.deb", 404), await of("/x.html", 200), await of("/x.deb?v=1", 200)], [true, true, false]);
});

test("no datagram and no ping goes to an address that this page did not give", async () => {
	const calls: string[] = [], { backend } = inner();
	const net = directFetch({ ...backend, udp: () => { calls.push("udp"); return { send() {}, close() {} }; }, ping: async () => { calls.push("ping"); return true; } }, sources);
	let refusal = "";
	net.udp!({ host: "198.19.1.1", port: 53 }, { onMessage() {}, onClose: (e) => { refusal = (e as { why?: string }).why!; } });
	const answer = await net.ping!("198.19.1.1", 100);
	assert.deepEqual([calls, answer, refusal], [[], false, "old-address"]);
});

test("a date proves nothing when the first answer came in the minute of the change", async () => {
	mock.timers.enable({ apis: ["Date"], now: Date.parse("Wed, 01 Jan 2025 00:00:30 GMT") });
	const same = { "last-modified": "Wed, 01 Jan 2025 00:00:00 GMT", date: "Wed, 01 Jan 2025 00:00:30 GMT" }, wait = stopped(same, same);
	await ticks(100);
	mock.timers.tick(120_000);
	const { guest } = await wait;
	assert.ok(guest.error);
	mock.timers.reset();
});

test("a stopped download does not go on at another URL behind a redirect", async () => {
	for (const [to, good] of [["https://one.example/v1.deb", true], ["https://one.example/v2.deb", false]] as const) {
		const { guest } = await stopped({ etag: '"1"' }, { etag: '"1"' }, "/latest.deb", ["https://one.example/v1.deb", to]);
		assert.equal(guest.error === null, good, to);
	}
});

test("a body that fails without a reason has no good end", async () => {
	for (const reason of [undefined, null, false, 0, ""]) {
		const { backend } = inner(), net = directFetch(backend, sources, { fetch: async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(3)); c.error(reason); } })) });
		const [ip] = await net.lookup("pkg.example"), guest = new Guest();
		net.connect({ host: ip!, port: 80 }, guest).write(get("/x.html"));
		await ticks(5);
		assert.ok(guest.error && !guest.text.endsWith("0\r\n\r\n"), `${String(reason)}: ${guest.log.join(" ")}`);
	}
});

test("a second request waits for the first answer, so none goes out twice", async () => {
	const { backend, seen } = inner(), asked: string[] = [];
	const net = directFetch(backend, { "pkg.example": "https://one.example" }, { fetch: async (u) => { asked.push(String(u)); await ticks(2); throw new TypeError("Failed to fetch"); } });
	const [ip] = await net.lookup("pkg.example");
	net.connect({ host: ip!, port: 80 }, new Guest()).write(enc.encode("GET /1 HTTP/1.1\r\nHost: pkg.example\r\n\r\nGET /2 HTTP/1.1\r\nHost: pkg.example\r\n\r\n"));
	await ticks(20);
	assert.deepEqual(asked, ["https://one.example/1"]);
	assert.match(seen[0]!.text, /GET \/1 [^]*GET \/2 /);
});

test("the body of a request that comes while an earlier one waits reaches the real host", async () => {
	const { backend, seen } = inner();
	let fail!: (e: Error) => void;
	const net = directFetch(backend, { "pkg.example": "https://one.example" }, { fetch: () => new Promise((_, no) => { fail = no; }) });
	const [ip] = await net.lookup("pkg.example"), conn = net.connect({ host: ip!, port: 80 }, new Guest());
	conn.write(get("/a"));
	conn.write(enc.encode("POST /u HTTP/1.1\r\nHost: pkg.example\r\nContent-Length: 3\r\n\r\n"));
	conn.write(enc.encode("abc"));
	await ticks();
	fail(new TypeError("Failed to fetch"));
	await ticks(5);
	assert.ok(seen[0]!.text.startsWith("GET /a ") && seen[0]!.text.endsWith("\r\n\r\nabc"), seen[0]!.text);
});

test("close() ends the fetches that go on", async () => {
	const { backend } = inner(), signals: AbortSignal[] = [];
	const net = directFetch(backend, sources, { fetch: (_u, init) => { signals.push(init!.signal!); return new Promise(() => {}); } });
	const [ip] = await net.lookup("pkg.example"), guest = new Guest();
	net.connect({ host: ip!, port: 80 }, guest).write(get("/x.deb"));
	await ticks();
	net.close!();
	assert.deepEqual([signals.map((s) => s.aborted), guest.log], [[true], ["connect", "error"]]);
});

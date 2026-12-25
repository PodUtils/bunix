// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { directFetch } from "../src/direct.ts";
import { Guest } from "./memory.ts";

const modified = "Wed, 01 Jan 2025 00:00:00 GMT";
const cases = [
	{ name: "missing origin date", date: null, first: null, next: null, resume: false },
	{ name: "invalid origin date", date: "unknown", first: null, next: null, resume: false },
	{ name: "recent origin date", date: modified, first: null, next: null, resume: false },
	{ name: "old modification time at the origin", date: "Wed, 01 Jan 2025 00:05:00 GMT", first: null, next: null, resume: true },
	{ name: "unchanged strong tag", date: null, first: '"v1"', next: '"v1"', resume: true },
	{ name: "changed strong tag", date: null, first: '"v1"', next: '"v2"', resume: false },
	{ name: "unterminated tag", date: null, first: '"v1', next: '"v1', resume: false },
	{ name: "two tags in the response field", date: null, first: '"v1", "v2"', next: '"v1", "v2"', resume: false },
];

for (const c of cases) {
	test(`resume a cut HTTP download with ${c.name}`, async (t) => {
		t.mock.timers.enable({ apis: ["Date"], now: Date.parse(modified) + 300_000 });
		const net = directFetch({
			async lookup() { throw new Error("unexpected fallback"); },
			connect() { throw new Error("unexpected fallback"); },
		}, { "files.example": "https://files.example" }, {
			fetch: async (_url, init) => {
				const range = new Headers(init?.headers).get("range");
				const headers = new Headers({ "content-length": range ? "2" : "4", "last-modified": modified });
				if (c.date) headers.set("date", c.date);
				const tag = range ? c.next : c.first;
				if (tag) headers.set("etag", tag);
				if (range) {
					assert.equal(range, "bytes=2-");
					headers.set("content-range", "bytes 2-3/4");
					return new Response(c.resume ? "CD" : "YZ", { status: 206, headers });
				}
				let sent = false;
				return new Response(new ReadableStream<Uint8Array>({
					pull(stream) {
						if (sent) return stream.error(new Error("connection cut"));
						sent = true;
						stream.enqueue(new TextEncoder().encode("AB"));
					},
				}, { highWaterMark: 0 }), { headers });
			},
		});
		t.after(() => net.close?.());
		const [ip] = await net.lookup("files.example"), guest = new Guest();
		net.connect({ host: ip!, port: 80 }, guest).write(new TextEncoder().encode("GET /build.zip HTTP/1.0\r\nHost: files.example\r\n\r\n"));
		await guest.until(() => guest.log.includes("close") || guest.error !== null);
		assert.deepEqual({
			body: guest.text.split("\r\n\r\n")[1],
			ended: guest.log.includes("end"),
			failed: guest.error !== null,
		}, { body: c.resume ? "ABCD" : "AB", ended: c.resume, failed: !c.resume });
	});
}

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { directFetch } from "../src/direct.ts";
import { Guest } from "./memory.ts";

const text = new TextEncoder();

for (const resume of [true, false]) {
	for (const offset of ["bytes 2-3/4", "bytes 0-1/4", null]) {
		const kind = resume ? "resuming a cut download" : "answering the guest's range request";
		test(`${kind} with Content-Range ${offset ?? "unavailable"}`, async (t) => {
			const requests: (string | null)[] = [];
			const net = directFetch({
				async lookup() { throw new Error("no other source"); },
				connect() { throw new Error("no other source"); },
			}, { "files.example": "https://files.example" }, {
				async fetch(_url, init) {
					const range = new Headers(init?.headers).get("range");
					requests.push(range);
					const headers = new Headers({ etag: '"build-1"', "content-length": range ? "2" : "4" });
					if (range) {
						if (offset) headers.set("content-range", offset);
						return new Response(offset === "bytes 2-3/4" ? "CD" : "AB", { status: 206, headers });
					}
					let sent = false;
					return new Response(new ReadableStream<Uint8Array>({
						pull(c) {
							if (sent) return c.error(new Error("connection cut"));
							c.enqueue(text.encode("AB"));
							sent = true;
						},
					}, { highWaterMark: 0 }), { headers });
				},
			});
			t.after(() => net.close?.());
			const guest = new Guest(), [host] = await net.lookup("files.example");
			const request = `GET /build.zip HTTP/1.0\r\nHost: files.example\r\n${resume ? "" : "Range: bytes=2-\r\n"}\r\n`;
			net.connect({ host: host!, port: 80 }, guest).write(text.encode(request));
			await guest.until(() => guest.error !== null || guest.log.includes("close"));
			assert.deepEqual(requests, resume ? [null, "bytes=2-"] : ["bytes=2-"]);
			const valid = offset === "bytes 2-3/4";
			const [head, body = ""] = guest.text.split("\r\n\r\n");
			assert.deepEqual({
				body, end: guest.log.includes("end"), error: guest.error !== null,
			}, {
				body: (resume ? "AB" : "") + (valid ? "CD" : ""), end: valid, error: !valid,
			});
			if (!resume && valid) assert.match(head!, /\r\nContent-Range: bytes 2-3\/4\r?$/im);
			if (!resume && !valid) assert.doesNotMatch(head!, /^HTTP\/1\.\d 206/m);
		});
	}
}

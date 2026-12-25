// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { test } from "node:test";
import { Content } from "../../src/content.ts";
import { PartsFile } from "../../src/parts.ts";
import { atSite, retryAt, SiteBusy } from "../../src/site-limit.ts";
import { MemCaches, release } from "./fakes.ts";

test("Retry-After accepts seconds or an HTTP date and gives a missing header ten seconds", () => {
	const now = Date.UTC(2026, 0, 1);
	for (const [header, ms] of [["60", 60_000], [new Date(now + 5000).toUTCString(), 5000],
		["0", 0], [null, 10_000], ["invalid", 10_000]] as const) {
		assert.equal(retryAt(header, now), now + ms);
	}
});

test("a refusal pauses the spare path for pieces and small files, while a separate origin can answer", async () => {
	const origin = "https://limited.test/", spare = origin + "r/", mirror = "https://mirror.test/";
	const data = await release(), requests: string[] = [];
	const get: typeof fetch = async (u) => {
		const url = new URL(String(u));
		requests.push(url.href);
		if (url.origin === new URL(origin).origin) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
		return new Response(url.pathname.endsWith("release.json") ? data.files.get(url.pathname.slice(1)) : "ok");
	};
	const c = new Content({ page: new URL(origin), spare: [spare, mirror], caches: new MemCaches(), fetch: get });
	assert.equal((await c.release(data.name)).title, data.release.title);
	const piece = new PartsFile({ digest: "ab".repeat(32), bytes: 2 }, [origin, spare, mirror], get);
	assert.equal(await new Response(await piece.pieces(0, 2)).text(), "ok");
	assert.deepEqual(requests.map((u) => new URL(u).origin), [origin, mirror, mirror].map((u) => new URL(u).origin));
	const stop = new AbortController(), blocked = new PartsFile(piece.file, [origin, spare], get);
	const read = new Response(await blocked.pieces(0, 2, { signal: stop.signal })).text();
	stop.abort();
	await assert.rejects(read, { name: "AbortError" });
	assert.equal(requests.length, 3);
});

test("the same origin can answer again when its deadline expires", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
	const url = new URL("https://pause.test/c/"), spare = new URL("/r/", url), signal = new AbortController().signal;
	let attempts = 0;
	const send = async () => ++attempts === 1 ? new Response(null, { status: 429, headers: { "Retry-After": "60" } }) : new Response("ok");
	await assert.rejects(atSite(url, signal, send), SiteBusy);
	t.mock.timers.tick(59_999);
	await assert.rejects(atSite(spare, signal, send), SiteBusy);
	assert.equal(attempts, 1);
	t.mock.timers.tick(1);
	assert.equal(await (await atSite(url, signal, send)).text(), "ok");
	assert.equal(attempts, 2);
});

test("one request checks a site after a pause and a second refusal without a date gets more time", async (t) => {
	const now = Date.UTC(2026, 0, 1), url = new URL("https://no-header.test/"), signal = new AbortController().signal;
	t.mock.timers.enable({ apis: ["Date"], now });
	const refuse = () => new Response(null, { status: 429 });
	await assert.rejects(atSite(url, signal, async () => refuse()), { until: now + 10_000 });
	t.mock.timers.tick(10_000);
	let sent = 0;
	const reply = Promise.withResolvers<Response>();
	const requests = Array.from({ length: 6 }, () => atSite(url, signal, () => { sent++; return reply.promise; }));
	reply.resolve(refuse());
	for (const request of requests) await assert.rejects(request, { until: now + 70_000 });
	assert.equal(sent, 1);
});

// SPDX-License-Identifier: 0BSD
// The site of bunix. Cloudflare serves the files. This Worker answers two
// paths:
//
//   /relay.json     the relays of the site with a token that is still good for
//                   a day or more. The page cannot ask the relay for a token
//                   itself, because the relay does not let a page read that
//                   answer (no CORS header).
//   /r/c/DIGEST/FILE  the same content as /c/DIGEST/FILE, from another store
//                   (R2). The page asks here when the first one fails.
//
// The page of an old version at /v/BUILD/ asks for both below its own address.

const RELAY = "https://tcp.ssh.relay.ajam.dev";
/** Hosts beside the first one, for the time when it does not answer. */
const MORE = 3;
/** A token of the relay is good for 72 h. The Worker keeps one for this time. */
const KEEP_S = 12 * 3600;

interface RelayFile { hosts: string[]; token: string; expires: number }
interface Pool { pool?: { host: string; kind?: string; rank: number }[] }
interface Env { ASSETS: Fetcher; CONTENT: R2Bucket }

async function ask<T>(path: string, init?: RequestInit): Promise<T> {
	const r = await fetch(new URL(path, RELAY), { ...init, signal: AbortSignal.timeout(10_000) });
	if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
	return await r.json<T>();
}

async function relays(): Promise<RelayFile> {
	const [{ token, expires }, { pool = [] }] = await Promise.all([
		ask<{ token: string; expires: number }>("/v1/mint", { method: "POST", body: "{}" }),
		ask<Pool>("/relays.json").catch((): Pool => ({})),
	]);
	const own = new URL(RELAY).host;
	const more = pool.filter((p) => p.kind === "cloudflare" && p.host !== own).sort((a, b) => a.rank - b.rank).map((p) => p.host);
	// The relay gives seconds or milliseconds since the epoch.
	return { hosts: [own, ...more.slice(0, MORE)], token, expires: expires < 1e12 ? expires * 1000 : expires };
}

/** As `_headers` of the site, for what the Worker answers itself. */
const COMMON = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin", "x-content-type-options": "nosniff" };
const TYPES: Record<string, string> = { js: "text/javascript; charset=utf-8", json: "application/json", wasm: "application/wasm", css: "text/css; charset=utf-8" };

/** No fault may stay in a cache: the page asks again. */
const none = (status: number): Response => new Response(null, { status, headers: { ...COMMON, "cache-control": "no-store" } });

async function spare(request: Request, env: Env, path: string): Promise<Response> {
	const key = /^\/r\/(c\/[0-9a-f]{64}\/[A-Za-z0-9_][A-Za-z0-9._-]*)$/.exec(path)?.[1];
	if (!key) return none(404);
	try {
		const o = request.method === "HEAD" ? await env.CONTENT.head(key) : await env.CONTENT.get(key);
		if (!o) return none(404);
		const headers = { ...COMMON, "content-type": TYPES[key.split(".").at(-1)!] ?? "application/octet-stream", "content-length": String(o.size), etag: o.httpEtag, "cache-control": "public, max-age=31536000, immutable" };
		return new Response("body" in o ? (o as R2ObjectBody).body : null, { headers });
	} catch {
		return none(503);
	}
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		url.pathname = url.pathname.replace(/^\/v\/[0-9a-f]{12}(?=\/(?:relay\.json$|r\/))/, "");
		if (url.pathname !== "/relay.json" && !url.pathname.startsWith("/r/")) return env.ASSETS.fetch(request);
		if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
		if (url.pathname !== "/relay.json") return spare(request, env, url.pathname);
		const key = new Request(new URL("/relay.json", url)), cache = caches.default, headers = { ...COMMON, "content-type": "application/json", "cache-control": "no-store" };
		let body = await (await cache.match(key))?.text();
		if (!body) {
			try {
				body = JSON.stringify(await relays());
			} catch (e) {
				// The text of a fault can have a part of the answer, and so of the token.
				console.error("relay.json: the relay gave no token", e instanceof Error ? e.name : "");
				return Response.json({ error: "the relay gave no token" }, { status: 503, headers });
			}
			ctx.waitUntil(cache.put(key, new Response(body, { headers: { ...headers, "cache-control": `public, max-age=${KEEP_S}` } })));
		}
		return new Response(body, { headers });
	},
} satisfies ExportedHandler<Env>;

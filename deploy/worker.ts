// SPDX-License-Identifier: 0BSD
// The site of bunix. Cloudflare serves the files. This Worker answers one
// path: /relay.json, the relays of the site with a token that is still good
// for a day or more. The page cannot ask the relay for a token itself,
// because the relay does not let a page read that answer (no CORS header).

const RELAY = "https://tcp.ssh.relay.ajam.dev";
/** Hosts beside the first one, for the time when it does not answer. */
const MORE = 3;
/** A token of the relay is good for 72 h. The Worker keeps one for this time. */
const KEEP_S = 12 * 3600;

interface RelayFile { hosts: string[]; token: string; expires: number }
interface Pool { pool?: { host: string; kind?: string; rank: number }[] }
interface Env { ASSETS: Fetcher }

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

const HEADERS = {
	"content-type": "application/json",
	"cross-origin-resource-policy": "same-origin",
	"x-content-type-options": "nosniff",
};

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/relay.json") return env.ASSETS.fetch(request);
		if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
		const key = new Request(new URL("/relay.json", url)), cache = caches.default;
		let body = await (await cache.match(key))?.text();
		if (!body) {
			try {
				body = JSON.stringify(await relays());
			} catch (e) {
				// The text of a fault can have a part of the answer, and so of the token.
				console.error("relay.json: the relay gave no token", e instanceof Error ? e.name : "");
				return Response.json({ error: "the relay gave no token" }, { status: 503, headers: { ...HEADERS, "cache-control": "no-store" } });
			}
			ctx.waitUntil(cache.put(key, new Response(body, { headers: { ...HEADERS, "cache-control": `public, max-age=${KEEP_S}` } })));
		}
		return new Response(body, { headers: { ...HEADERS, "cache-control": "no-store" } });
	},
} satisfies ExportedHandler<Env>;

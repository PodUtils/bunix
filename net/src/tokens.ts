// SPDX-License-Identifier: 0BSD
// The tokens and the hosts of the forward road for a page. The relay makes a
// token for anybody, but a page cannot read its answer today (no CORS). So
// the site of the page carries a file with a fresh token, a running guest
// can make the next one, and the user can name a relay of their own.

export interface RelayFile {
	/** The hosts of the pool that take a page, the best one first. */
	hosts: string[];
	/** Hosts that are no Durable Objects: an open connection costs nothing there. They come first for programs that keep one open. */
	quiet?: string[];
	token: string;
	/** Milliseconds since the epoch. */
	expires: number;
}

/** The token goes to this host, so a word that is no full name is left out. */
const HOST = /^(localhost|([a-z0-9-]+\.)+[a-z0-9-]+)(:\d+)?$/i;

interface Held {
	token: string;
	expires: number;
	doubt?: boolean;
}

/** A token with less time than this is replaced when another one is there. */
const SHORT_MS = 10 * 60_000;
/** Read the file again after this time at the earliest. */
const AGAIN_MS = 60_000;
/** An answer of the site or of the mint takes no longer. */
const READ_MS = 10_000;
/** Ports of short connections; a program on another port (ssh, a database, chat, mail) can keep its connection for hours. */
const SHORT_PORTS = new Set([53, 80, 443, 3128, 8000, 8080, 8443, 9418]);

export interface Tokens {
	hosts: (port: number) => readonly string[];
	/** `refused`: a token that no relay took. */
	token: (refused: string | null) => Promise<string>;
	/** A token from elsewhere: a guest made it, or the relay answered the page. */
	give(token: string, expires: number): void;
	/** When the best token ends, for a guest that makes the next one. 0: there is none. */
	readonly expires: number;
}

interface TokenOptions {
	mint?: (signal: AbortSignal) => Promise<{ token: string; expires: number }>;
	fetch?: typeof fetch;
	/** The card can retire while the site is sending the relay list. */
	signal?: AbortSignal;
}

/**
 * `file`: the URL of the file on the page's own site, or its content.
 * `mint`: a way to get a token now; it can fail.
 */
export function relayTokens(file: string | RelayFile, options: TokenOptions = {}): Tokens {
	const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
	let hosts: string[] = [], quiet: string[] = [], held: Held[] = [], readAt = -Infinity, reading: Promise<void> | null = null, hurriedAt = -Infinity;
	/** One that no relay refused comes first, then the one that lives longest. */
	const rank = (t: Held) => t.expires - (t.doubt ? 1e13 : 0);
	const best = () => held.reduce<Held | null>((a, b) => (a && rank(a) >= rank(b) ? a : b), null);
	const keep = (token: string, expires: number) => {
		// The site can still give one that was refused.
		const doubt = held.find((t) => t.token === token)?.doubt;
		held = held.filter((t) => t.expires > Date.now() && t.token !== token);
		if (token && expires > Date.now()) held.push({ token, expires, ...(doubt && { doubt }) });
	};
	const take = (f: RelayFile) => {
		const names = (list: string[] = []) => list.filter((h) => HOST.test(h));
		if (names(f.hosts).length) [hosts, quiet] = [names(f.hosts), names(f.quiet)];
		keep(f.token, f.expires);
	};
	if (typeof file !== "string") take(file);

	/** What `ask` gives, or null after `READ_MS`: a late answer is an old one, and nobody waits for ever. */
	async function soon<T>(ask: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
		const limit = new AbortController();
		const signal = options.signal ? AbortSignal.any([options.signal, limit.signal]) : limit.signal;
		if (signal.aborted) return null;
		const stopped = Promise.withResolvers<null>();
		const cancel = () => stopped.resolve(null);
		signal.addEventListener("abort", cancel, { once: true });
		const timer = setTimeout(() => limit.abort(), READ_MS);
		try {
			return await Promise.race([ask(signal), stopped.promise]);
		} catch {
			return null;
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
		}
	}

	async function read(): Promise<void> {
		readAt = Date.now();
		if (typeof file === "string") {
			const now = await soon(async signal => {
				const r = await doFetch(file, { cache: "no-cache", signal });
				return r.ok ? await r.json() as RelayFile : null;
			});
			if (options.signal?.aborted) return;
			if (now) take(now);
		}
		const { mint } = options, token = best();
		if (!mint || (token && !token.doubt && token.expires - Date.now() >= SHORT_MS)) return;
		const made = await soon(mint);
		if (made && !options.signal?.aborted) keep(made.token, made.expires);
	}

	return {
		hosts: (port) => (SHORT_PORTS.has(port) ? [...hosts, ...quiet] : [...quiet, ...hosts]),
		async token(refused) {
			options.signal?.throwIfAborted();
			// The relay can have a new secret. But the network can also be away, so
			// the token stays in use until there is another one.
			const bad = held.find((t) => t.token === refused && !t.doubt), now = best();
			if (bad) {
				bad.doubt = true;
				// While the relays are away, each token looks refused, and the site has a new one each time.
				if (Date.now() - hurriedAt > AGAIN_MS) {
					hurriedAt = Date.now();
					readAt = -Infinity;
				}
			}
			const bare = typeof file === "string" && !hosts.length;
			if ((!now || now.doubt || bare || now.expires - Date.now() < SHORT_MS) && Date.now() - readAt > AGAIN_MS) reading ??= read().finally(() => { reading = null; });
			if (!best() && reading) await reading;
			options.signal?.throwIfAborted();
			const token = best();
			if (!token) throw new Error("no token for the relay");
			return token.token;
		},
		give: keep,
		get expires() { return best()?.expires ?? 0; },
	};
}

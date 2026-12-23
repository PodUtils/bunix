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
const READ_MS = 15_000;
/** Ports of short connections; a program on another port (ssh, a database, chat, mail) can keep its connection for hours. */
const SHORT_PORTS = new Set([53, 80, 443, 3128, 8000, 8080, 8443, 9418]);

export interface Tokens {
	hosts: (port: number) => readonly string[];
	token: (refused: boolean) => Promise<string>;
	/** A token from elsewhere: a guest made it, or the relay answered the page. */
	give(token: string, expires: number): void;
	/** When the best token ends, for a guest that makes the next one. 0: there is none. */
	readonly expires: number;
}

/**
 * `file`: the URL of the file on the page's own site, or its content.
 * `mint`: a way to get a token now; it can fail.
 */
export function relayTokens(file: string | RelayFile, options: { mint?: () => Promise<{ token: string; expires: number }>; fetch?: typeof fetch } = {}): Tokens {
	const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
	let hosts: string[] = [], quiet: string[] = [], held: Held[] = [], readAt = -Infinity, reading: Promise<void> | null = null;
	/** One that no relay refused comes first, then the one that lives longest. */
	const rank = (t: Held) => t.expires - (t.doubt ? 1e13 : 0);
	const best = () => held.reduce<Held | null>((a, b) => (a && rank(a) >= rank(b) ? a : b), null);
	const keep = (token: string, expires: number) => {
		held = held.filter((t) => t.expires > Date.now() && t.token !== token);
		if (token && expires > Date.now()) held.push({ token, expires });
	};
	const take = (f: RelayFile) => {
		const names = (list: string[] = []) => list.filter((h) => HOST.test(h));
		if (names(f.hosts).length) [hosts, quiet] = [names(f.hosts), names(f.quiet)];
		keep(f.token, f.expires);
	};
	if (typeof file !== "string") take(file);

	async function read(): Promise<void> {
		readAt = Date.now();
		const bad = best()?.doubt ? best()!.token : null;
		if (typeof file === "string") {
			await doFetch(file, { cache: "no-cache" }).then(async (r) => { if (r.ok) take(await r.json() as RelayFile); }).catch(() => {});
		}
		if (!best() || best()!.token === bad || best()!.expires - Date.now() < SHORT_MS) await options.mint?.().then((t) => keep(t.token, t.expires)).catch(() => {});
		// The site can still give the token that was refused: any other one goes first.
		const old = held.find((t) => t.token === bad);
		if (old) old.doubt = held.length > 1;
	}
	/** `read`, but a site that never answers does not hold the connections for ever. */
	const readSoon = () => new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, READ_MS);
		void read().finally(() => {
			clearTimeout(timer);
			resolve();
		});
	});

	return {
		hosts: (port) => (SHORT_PORTS.has(port) ? [...hosts, ...quiet] : [...quiet, ...hosts]),
		async token(refused) {
			const now = best();
			// The relay can have a new secret. But the network can also be away, so
			// the token stays in use until there is another one.
			if (refused && now) now.doubt = true;
			if ((!now || now.doubt || now.expires - Date.now() < SHORT_MS) && Date.now() - readAt > AGAIN_MS) reading ??= readSoon().finally(() => { reading = null; });
			if (!best() && reading) await reading;
			const token = best();
			if (!token) throw new Error("no token for the relay");
			return token.token;
		},
		give: keep,
		get expires() { return best()?.expires ?? 0; },
	};
}

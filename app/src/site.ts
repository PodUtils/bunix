// SPDX-License-Identifier: 0BSD
// The files at the top of the site: site.json, which the build writes, and
// config.json, which belongs to the owner of the site.

import { isDigest, type Digest } from "./release.ts";

export interface Site {
	format: 1;
	/** Names this build of the page. */
	build: string;
	/** The small files of the page, for the service worker. */
	shell: string[];
	/** The release for new machines: c/HASH/release.json. */
	release: Digest;
}

export interface Config {
	/** Other places of the content, asked before this site: addresses of directories with c/. */
	mirrors?: string[];
	/** Places that are asked when this site has a fault: other storage behind the same address (deploy/). */
	spare?: string[];
	/**
	 * The relays of the site: the address of a file with their hosts and a
	 * token (net/, RelayFile), relative to the page. A schedule of the site
	 * writes a new one before the token ends.
	 */
	relayFile?: string;
	/** Wisp servers for raw connections, before relayFile. */
	relay?: string | string[];
	/** Host name to addresses that let a page read them: plain HTTP of the guest goes there. */
	hosts?: Record<string, string | string[]>;
}

export const MiB = 1048576;

const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string");
const addresses = (x: unknown): string[] | undefined => (strings(x) ? x.filter((s) => URL.canParse(s, "https://x/")) : undefined);

/** The settings, each one in its right form. A field with another form is as one that is not there: a mistake of the owner must not stop the page. */
export function readConfig(x: unknown): Config {
	if (typeof x !== "object" || x === null || Array.isArray(x)) return {};
	const c = x as Record<string, unknown>, relay = typeof c.relay === "string" ? [c.relay] : c.relay;
	const hosts = typeof c.hosts === "object" && c.hosts !== null ? Object.entries(c.hosts).filter((e): e is [string, string | string[]] => typeof e[1] === "string" || strings(e[1])) : [];
	return {
		mirrors: addresses(c.mirrors), spare: addresses(c.spare), relayFile: typeof c.relayFile === "string" ? c.relayFile : undefined,
		relay: strings(relay) ? relay : undefined, hosts: Object.fromEntries(hosts),
	};
}

/** Null: there is no such file, or no answer in `ms`. A host that hangs must not hold up the page. */
async function json<T>(url: URL, ms: number): Promise<T | null> {
	try {
		const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
		return r.ok ? await r.json() as T : null;
	} catch {
		return null;
	}
}

/** `build`: that of the page. The service worker then answers with the facts of the same build (sw.ts), and a host ignores it. */
export async function loadSite(base: URL, build?: string): Promise<{ site: Site; config: Config }> {
	const [site, config] = await Promise.all([json<Site>(new URL(build ? `site.json?of=${build}` : "site.json", base), 30_000), json<unknown>(new URL("config.json", base), 10_000)]);
	if (!site || site.format !== 1 || !isDigest(site.release)) throw Object.assign(new Error("site.json"), { code: "content-missing", detail: "site.json is missing or damaged" });
	return { site, config: readConfig(config) };
}

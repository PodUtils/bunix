// SPDX-License-Identifier: 0BSD
// What a build of the site consists of (site.json, made by pack.ts), and what
// its owner can change without a build (config.json).

/** A large file that the build cut in parts, because many static hosts limit the size of a file. */
export interface Parts {
	/** The directory of the parts, relative to site.json. The parts have the names 0000, 0001 and so on. */
	dir: string;
	size: number;
	/** Bytes in each part; the last one is smaller. */
	part: number;
	sha256: string;
}

export interface Golden extends Parts {
	/** Bytes of the disk section, for the progress display. */
	disk: number;
}

export interface Site {
	version: 1;
	/** Names this build of the page. */
	build: string;
	/** The files of a visit that works offline, for the service worker. */
	shell: string[];
	kernel: { url: string; bytes: number; /** Changes when a snapshot of the last build is of no use. */ id: string };
	image: Parts & { id: string; /** Bytes that a boot reads first. */ boot: number };
	/** A started machine that each new user gets a copy of. */
	golden: Golden | null;
	/** Code of the image that was translated ahead of time (aot/): wasm files that the page compiles, as the kernel. */
	packs?: { url: string; bytes: number }[];
	/** The desktop part, if this build has it (desktop.ts): its module, and the least memory in MiB. */
	desktop?: { module: string; memoryMiB: number } | null;
	cmdline: string;
	/** Bytes that a first start gets from the site, for the text on the first page. */
	firstBytes: number;
	memoryMiB: number;
	diskGiB: number;
}

export interface Config {
	/**
	 * The relays of the site: the address of a file with their hosts and a
	 * token (net/, RelayFile), relative to the page. A schedule of the site
	 * writes a new one before the token ends.
	 */
	relayFile?: string;
	/** Wisp servers for raw connections, in place of relayFile or before it. */
	relay?: string | string[];
	/** Host name to addresses of mirrors that let a page read them: plain HTTP of the guest goes there. */
	mirrors?: Record<string, string | string[]>;
}

/** What the page gives its kernel worker beside the options of mem/. */
export interface Extra {
	disk: { path: string; bytes: number };
	image: Site["image"] & { base: string };
	golden: (Golden & { base: string }) | null;
}

export const DISK_PATH = "bunix/main";
/** The directory of the snapshot and the image cache (mem/). */
export const DIR = "bunix";
export const MiB = 1048576;

/** The text in the superblock of the disk: which image its changes belong to. */
export const diskIdentity = (sha256: string): string => `bunix image=${sha256}`;
export const imageOfDisk = (identity: string): string | null => /^bunix image=([0-9a-f]{64})$/.exec(identity)?.[1] ?? null;

async function json<T>(url: URL, init?: RequestInit): Promise<T | null> {
	const r = await fetch(url, init).catch(() => null);
	return r?.ok ? await r.json() as T : null;
}

/**
 * The record of an image by its hash. A machine stays with the image that it
 * was made with, also after the site has a newer one for new machines.
 */
export async function imageRecord(site: Site, page: URL, sha256: string, known: Site["image"] | null): Promise<Site["image"] | null> {
	for (const i of [site.image, known]) if (i?.sha256 === sha256) return i;
	const i = await json<Site["image"]>(new URL(`i/${sha256.slice(0, 16)}/image.json`, page));
	return i?.sha256 === sha256 ? i : null;
}

export async function loadSite(base: URL): Promise<{ site: Site; config: Config }> {
	const [site, config] = await Promise.all([json<Site>(new URL("site.json", base)), json<Config>(new URL("config.json", base))]);
	if (!site || site.version !== 1) throw new Error("site.json is missing or damaged");
	return { site, config: config ?? {} };
}

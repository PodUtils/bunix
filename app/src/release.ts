// SPDX-License-Identifier: 0BSD
// What a release is made of. The build writes one file, release.json, that
// names each part by its SHA-256 and says what it is for. A machine keeps the
// release that it was made with. The page itself is not a part: it is always
// the newest one, and it speaks to the runtime of any release (mem/,
// protocol.ts).
//
// The address of a part comes from its hash: c/HASH/NAME, under the page or
// under a mirror (config.json). So a part can move, and a kept copy stays good.

export type Digest = string;

export type Role =
	/** The kernel's worker of the SDK, its helper for more CPUs, and the codec: small files in one directory. */
	| "runtime"
	| "kernel" | "image" | "golden"
	/** Code of the image, translated ahead of time. Linux runs without it, only slower. */
	| "pack"
	| "desktop";

/** `prompt`: Linux does not start without it. `offline`: a later start without internet needs it. `demand`: only when it is used. */
export type Need = "prompt" | "offline" | "demand";

export interface Part {
	role: Role;
	need: Need;
	/** Bytes of all its files. */
	bytes: number;
	/** The files, relative to c/HASH/. A large file is cut in pieces (pieceName). */
	files: string[];
	/** Bytes in each piece; the last one is smaller. Not there: the files are whole. */
	piece?: number;
	/** What the code in it expects of the kernel (packs). A pack with another ABI is left out. */
	abi?: string;
	/** Bytes that a start reads first (image), or bytes of the disk section (golden). */
	first?: number;
	/** For a large file: 16 bytes of the SHA-256 of each chunk of 256 KiB, in base64. */
	chunks?: string;
	/** A word for people, for example web-13.8-0de49e9f. */
	title?: string;
}

/** What the disks of a machine are for, in the order in which the host attaches them. The guest finds them by their labels. */
export type DiskRole = "base" | "changes";

/** What a system can do. Without an ability the page takes the slower way that always works: a cold boot from the disk. */
export type Ability =
	/** The kernel can be saved and go on in another worker. */
	| "save"
	/** Also while a program is stopped (Ctrl-Z). */
	| "save-stopped"
	/** The guest tells how it uses its memory, so the page can give the rest back. */
	| "memory";

/**
 * What the page asks of a guest. The page knows no path, no unit, no user and
 * no device of a guest: the system gives a script for each operation, and
 * the page runs it with `shell` as the administrator. Exit 0: done.
 */
export interface Contract {
	version: 1;
	/** The program that runs a script, which is its last argument. */
	shell: string[];
	ops: {
		/** Prints three lines: the kernel, the count of processors, the memory in MiB. */
		about: string;
		/** Before each save. If it fails, the machine is not saved. */
		before?: string;
		/** After a save that the machine goes on from. It must not write to the disk. */
		after?: string;
		/** After a start from a saved machine in another page: the network is new. */
		restored?: string;
		/** Once in a copy of the golden machine: a new name and new keys. MAC has the new network address. */
		identity?: string;
		/** End as a real PC does. They return at once. */
		off: string;
		restart: string;
	};
	/** A script that stays and answers the lines m (memory), d (drop clean caches) and s (stopped programs): mem/, agent.ts. */
	agent?: string;
}

/** What to start: a kernel, a base image, and what belongs to them. The user picks one by its title. */
export interface System {
	title: string;
	/** For a report, and for tools. The page decides nothing by it. */
	family: string;
	guest: { cpu: string; page: number };
	kernel: Digest;
	/** The form of the kernel that starts: width of its addresses, and more than one CPU or not. */
	variant: { width: 32 | 64; smp: boolean };
	image: Digest;
	golden: Digest | null;
	packs: Digest[];
	runtime: Digest;
	/** The number of the messages that the runtime speaks (mem/, protocol.ts). */
	protocol: number;
	/** Names the form of a saved machine: kernel variant, state of the SDK, set of devices. */
	restoreAbi: string;
	/** What a pack must fit. */
	packAbi: string;
	/** The desktop part, if the release has it (desktop.ts): its module for the page, its module for the kernel's worker, and the least memory in MiB. */
	desktop?: { part: Digest; module: string; worker: string; memoryMiB: number } | null;
	disks: DiskRole[];
	abilities: Ability[];
	contract: Contract;
	cmdline: string;
	cpus: number;
	memoryMiB: number;
	diskGiB: number;
	/** Bytes that a first start gets before the prompt. */
	firstBytes: number;
}

export interface Release {
	format: 1;
	/** A word for people. The name of a release is the hash of its file. */
	title: string;
	/** The one that a new user gets. */
	system: string;
	systems: Record<string, System>;
	parts: Record<Digest, Part>;
}

export const FORMAT = 1;
const HEX = /^[0-9a-f]{64}$/;
export const isDigest = (x: unknown): x is Digest => typeof x === "string" && HEX.test(x);
export const contentPath = (d: Digest, file: string): string => `c/${d}/${file}`;
/** The size is in the name: the same content in other pieces has other addresses. */
export const pieceName = (i: number, piece: number): string => `${piece / 1024}k-${String(i).padStart(4, "0")}`;
export const isPiece = (name: string): boolean => /^\d+k-\d{4}$/.test(name);

export async function digestOf(b: Uint8Array | ArrayBuffer): Promise<Digest> {
	return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>)), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Read a release, or say why this page cannot use it. */
export function parseRelease(text: string): Release {
	const r = JSON.parse(text) as Release;
	const bad = (why: string) => Object.assign(new Error(`the release is not usable: ${why}`), { code: "content-damaged", detail: why });
	if (r.format !== FORMAT) throw Object.assign(bad(`format ${r.format}`), { code: "protocol" });
	for (const [d, p] of Object.entries(r.parts)) if (!isDigest(d) || !p.files.length || !(p.bytes > 0)) throw bad(`part ${d}`);
	for (const [name, p] of Object.entries(r.systems)) {
		for (const d of [p.kernel, p.image, p.runtime, ...(p.golden ? [p.golden] : []), ...(p.desktop ? [p.desktop.part] : []), ...p.packs]) if (!r.parts[d]) throw bad(`${name} names ${d}, which is no part`);
	}
	if (!r.systems[r.system]) throw bad(`no system ${r.system}`);
	return r;
}

/** All parts that a machine of this system uses. */
export const partsOf = (p: System): Digest[] => [p.kernel, p.image, p.runtime, ...p.packs, ...(p.golden ? [p.golden] : []), ...(p.desktop ? [p.desktop.part] : [])];

/** A part of a release with its name. */
export interface Named extends Part {
	digest: Digest;
}
export function part(r: Release, d: Digest): Named {
	return { ...r.parts[d]!, digest: d };
}

/**
 * The next release of a machine: the new kernel and runtime with the image
 * that the machine has. The image under a machine never changes, because the
 * changes of the machine lie on it.
 */
export function onImage(next: Release, old: Release, system: string): Release {
	const n = next.systems[system], o = old.systems[system];
	if (!n || !o || n.guest.cpu !== o.guest.cpu) return old;
	if (n.image === o.image) return next;
	const merged: System = { ...n, image: o.image, golden: null, packs: n.packs.filter((d) => o.packs.includes(d)), memoryMiB: n.memoryMiB };
	return { ...next, title: `${next.title} on ${old.title}`, system, systems: { [system]: merged }, parts: { ...next.parts, [o.image]: old.parts[o.image]!, ...Object.fromEntries(merged.packs.map((d) => [d, next.parts[d]!])) } };
}

export const base64Bytes = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

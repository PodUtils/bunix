// SPDX-License-Identifier: 0BSD
// What a release is made of. The build writes one file, release.json, that
// names each part by its SHA-256 and says what it is for. A machine keeps the
// release that it was made with. The page itself is not a part: it is always
// the newest one, and it speaks to the runtime of any release (mem/,
// protocol.ts).
//
// The address of a part comes from its hash: c/HASH/NAME, under the page or
// under a mirror (config.json). So a part can move, and a kept copy stays good.

import { sameList, screenFor, validLayers } from "../systems/layers.ts";

export type Digest = string;

export type Role =
	/** The kernel's worker of the SDK, its helper for more CPUs, and the codec: small files in one directory. */
	| "runtime"
	| "kernel" | "image" | "golden"
	/** Code of the image, translated ahead of time. Linux runs without it, only slower. */
	| "pack"
	/** The files of a feature: a read-only disk between the image and the changes. */
	| "layer"
	/** A package of ours, which the page gives to the package manager of a Linux that is there (setup/bring.ts). */
	| "package"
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
	/** The hash of that list. The kept chunks of an image are under this name, so nobody can put other bytes there. */
	tree?: Digest;
	/** This image came in a saved file, and no site had it: only this browser has its bytes. */
	own?: true;
	/** A layer of these features only. Not there: it belongs to all of its selection. */
	of?: string[];
	/** A word for people, for example web-13.8-0de49e9f. */
	title?: string;
	/** Where these bytes were made: "PodUtils/podos run 123". No page reads it: a site without it does not go public (scripts/origin.mjs). */
	origin?: string;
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
	| "memory"
	/** Of the kernel: a program hears at close() that the PC could not keep its file (podos patch linux/0009). Without it `mv` onto a full drive deletes the only copy, so there are no folders of the PC. */
	| "close-errors";
/** These come with the kernel, and the others with the image. */
const OF_KERNEL: Ability[] = ["close-errors"];

/**
 * The one program of the guest that the page calls (guest-ops.ts). The page
 * knows no other path, no unit, no user and no device of a guest. It comes
 * from the description of the image (NAME.kwroot.json, `agent`).
 */
export interface GuestAgent {
	path: string;
	version: number;
	/** The time limit of each operation in seconds. An operation that is not here is not there. */
	limits: Record<string, number>;
	/** What it can do more. `new-link`: end the connections that went through the page before. */
	abilities?: string[];
}

/**
 * Programs that a user can pick in setup. It is here only when the build has
 * installed it, started it and checked it with this system. The words for its
 * id, its group and what it needs come from features/catalog.json.
 */
export interface Feature {
	group: string;
	/** A part of the recommended setup. */
	recommended?: boolean;
	/** Ids of features that it needs. */
	needs: string[];
	/** Names for the package manager of the system. */
	packages: string[];
	/** One of `packages` is a file of the site, and `brings` are the packages of the system that it needs. Linux gets no other source of packages for it. */
	own?: { part: Digest; brings: string[]; version: string; size: number; space: number };
	/** The same packages as a layer: files that lie between the image and the changes. Null: the guest installs the packages. */
	layer: Digest | null;
	packs: Digest[];
	/** A program with its arguments that switches it on after its packages are there, and one that switches it off again. They run as root. */
	on?: string[];
	off?: string[];
	/** A program with its arguments that ends with 0 when the feature works. Setup runs it as the user before it says "ready". */
	check?: string[];
	/** The least memory in MiB with which it works as it should, if that is more than the system has. */
	memoryMiB?: number;
	/** Bytes that the package manager gets, bytes on the drive after it, and seconds that it took on the PC of the build. */
	bytes: number;
	space: number;
	seconds: number;
	/** The image has it already, so no package and no layer comes for it. */
	onBase?: true;
}

/**
 * Features that the build has installed together. Each layer is a disk with
 * files that lie between the image and the changes. The last one has what
 * depends on all of them, such as the list of the packages. So a machine has
 * the layers of one selection, all of them, and the package manager brings
 * the other features.
 */
export interface Selection {
	features: string[];
	/** The lowest one first. */
	layers: Digest[];
	golden: Digest | null;
}

/** What to start: a kernel, a base image, and what belongs to them. The user picks one by its title. */
export interface System {
	title: string;
	/** The version of the system, for the names of machines: 13.8. */
	version?: string;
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
	/** The system has English only: its C library knows no other language. */
	english?: boolean;
	/** What setup offers with this system, by id. */
	features?: Record<string, Feature>;
	/** The selections that a new machine can have. The release of a machine has none (systems/layers.ts). */
	selections?: Selection[];
	/** Only in the release of a machine: the layers over its image, and the features that are in them. */
	layers?: Digest[];
	layered?: string[];
	agent: GuestAgent;
	/** Where folders of the PC appear in the guest, and who owns them. Not there: the system cannot have them. */
	folders?: { path: string; uid: number; gid: number };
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
/** The name of a system. It goes into saved files, so it never gets another meaning. */
export const isSystemId = (x: unknown): x is string => typeof x === "string" && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(x);
/** The name of a file in a part. It has no directory in it, in any spelling. */
export const isFileName = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(x);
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
	for (const [d, p] of Object.entries(r.parts)) if (!isDigest(d) || !p.files.length || !p.files.every(isFileName) || !Number.isSafeInteger(p.bytes) || p.bytes <= 0) throw bad(`part ${d}`);
	for (const [name, p] of Object.entries(r.systems)) {
		if (!isSystemId(name)) throw bad(`the name ${name}`);
		if (!p.agent?.path) throw bad(`${name} has no guest program`);
		for (const l of [...(p.layers ? [p.layers] : []), ...(p.selections ?? []).map((s) => s.layers)]) if (!validLayers(l, p.image) || l.some((d) => r.parts[d]?.role !== "layer")) throw bad(`the layers of ${name}`);
		for (const d of partsOf(p)) if (!r.parts[d]) throw bad(`${name} names ${d}, which is no part`);
	}
	for (const { desktop: d } of Object.values(r.systems)) if (d && !r.parts[d.part]!.files.includes(d.module)) throw bad(`no module ${d.module}`);
	if (!r.systems[r.system]) throw bad(`no system ${r.system}`);
	return r;
}

const golden = (x: { golden: Digest | null }): Digest[] => (x.golden ? [x.golden] : []);
/** All parts that this system names. */
export const partsOf = (p: System): Digest[] => [
	p.kernel, p.image, ...p.layers ?? [], p.runtime, ...p.packs, ...golden(p), ...(p.desktop ? [p.desktop.part] : []), ...featureParts(p),
	...(p.selections ?? []).flatMap((s) => [...s.layers, ...golden(s)]),
];
const featureParts = (p: System): Digest[] => Object.values(p.features ?? {}).flatMap((f) => [...(f.layer ? [f.layer] : []), ...(f.own ? [f.own.part] : []), ...f.packs]);

/** The name of the place where the chunks of an image are kept. */
export const treeOf = (chunks: string): Promise<Digest> => digestOf(base64Bytes(chunks));

/** A part of a release with its name. */
export interface Named extends Part {
	digest: Digest;
}
export function part(r: Release, d: Digest): Named {
	return { ...r.parts[d]!, digest: d };
}

/** Bytes of the image of this system and of the layers over it. */
export const baseBytes = (r: Release, p: System): number => [p.image, ...p.layers ?? []].reduce((n, d) => n + (r.parts[d]?.bytes ?? 0), 0);

/**
 * The next release of a machine: the new kernel and runtime with the image
 * and the layers that the machine has. They never change under a machine,
 * because its changes lie on them. So all that belongs to the image stays
 * too: the guest program, the command line, the disks, the desktop.
 * `features`: those of the machine. It can have got a desktop later.
 */
export function onImage(next: Release, old: Release, system: string, features: readonly string[] = []): Release {
	const was = old.systems[system];
	if (!was) return old;
	// What another machine could have is of no use for this one.
	const { selections: _, ...o } = was, fits = ({ guest: g }: System) => g.cpu === o.guest.cpu && g.page === o.guest.page, n = next.systems[system] ?? Object.values(next.systems).find(fits);
	if (!n || !fits(n)) return old;
	const { layers = [] } = o, same = n.image === o.image && next.systems[system] !== undefined && (!layers.length || !!n.selections?.some((s) => sameList(s.layers, layers)));
	const merged: System = {
		...o, kernel: n.kernel, variant: n.variant, runtime: n.runtime, protocol: n.protocol, restoreAbi: n.restoreAbi, packAbi: n.packAbi, golden: null,
		// These are made for one image. The page leaves out the packs that the new kernel cannot use.
		packs: same ? n.packs : o.packs, desktop: same ? screenFor(n, [...o.layered ?? [], ...features, ...(o.desktop ? ["desktop"] : [])]) : o.desktop, abilities: [...o.abilities.filter((a) => n.abilities.includes(a) && !OF_KERNEL.includes(a)), ...n.abilities.filter((a) => OF_KERNEL.includes(a))], memoryMiB: n.memoryMiB,
	};
	// The machine has all of it already.
	if (JSON.stringify(merged) === JSON.stringify({ ...o, golden: null })) return old;
	const parts = Object.fromEntries(partsOf(merged).map((d) => [d, next.parts[d] ?? old.parts[d]!]));
	return { format: FORMAT, title: same ? next.title : `${next.title} on ${old.parts[o.image]?.title ?? old.title}`, system, systems: { [system]: merged }, parts };
}

export const base64Bytes = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

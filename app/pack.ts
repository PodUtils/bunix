// SPDX-License-Identifier: 0BSD
// Put the site together from the parts that build.sh made.
//
//   index.html sw.js site.json config.json ...   ask the server each time
//   p/BUILD/              the page's own scripts
//   c/HASH/               content: each part of a release under its SHA-256
//   c/HASH/release.json   the release: what the parts are, and what they are for
//
// c/ only grows. A machine stays with the release that it was made with, so
// the owner of a site keeps the old directories there. What a browser needs
// for a machine is also in the browser and in a file that was saved with the
// whole system.

import { createHash } from "node:crypto";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { PROTOCOL } from "../mem/src/protocol.ts";
import { contentPath, parseRelease, pieceName, type Digest, type Need, type Part, type Release, type Role, type Selection, type System } from "./src/release.ts";
import type { Published } from "./src/releases.ts";
import type { Site } from "./src/site.ts";
import { canBeGolden, packages, sourceHash, type FeatureResults, type Package } from "./systems.ts";

const env = (k: string) => process.env[k] ?? (() => { throw new Error(`set ${k}`); })();
const here = import.meta.dirname, work = env("WORK"), out = env("OUT");
/** Free hosts take files of 25 MB (Cloudflare Pages) to 100 MB (GitHub Pages). */
/** The page loads whole pieces (src/parts.ts). README.md has the numbers for other sizes. */
const PIECE = Number(process.env.PIECE_KIB ?? 1024) * 1024;
/** Chunks of the image cache (mem/, chunkstore.ts), and the bytes of each hash in the list (image.ts). */
const CHUNK = 256 * 1024, CHUNK_HASH = 16;

const sha256 = (b: Uint8Array | string): Digest => createHash("sha256").update(b).digest("hex");

/** Call `each` with each block of a file. */
function blocks(path: string, size: number, each: (b: Buffer, i: number) => void): void {
	const fd = openSync(path, "r"), b = Buffer.alloc(size);
	for (let i = 0; ; i++) {
		let n = 0;
		for (let k; n < size && (k = readSync(fd, b, n, size - n, null)) > 0;) n += k;
		if (n) each(b.subarray(0, n), i);
		if (n < size) break;
	}
	closeSync(fd);
}

const parts: Record<Digest, Part> = {};
function put(d: Digest, name: string, bytes: Uint8Array): void {
	mkdirSync(join(out, "c", d), { recursive: true });
	const file = join(out, contentPath(d, name));
	if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes);
}

/** A part of one file. */
function one(role: Role, need: Need, name: string, bytes: Uint8Array, more: Partial<Part> = {}): Digest {
	const d = sha256(bytes);
	put(d, name, bytes);
	parts[d] = { role, need, bytes: bytes.length, files: [name], ...more };
	return d;
}

/** A part of several files: its name is the hash of the list of their hashes (src/content.ts, partDigest). */
function several(role: Role, need: Need, dir: string, names: string[], more: Partial<Part> = {}): Digest {
	const files = names.map((n): [string, Buffer] => [n, readFileSync(join(dir, n))]), d = sha256(files.map(([n, b]) => `${sha256(b)}  ${n}\n`).sort().join(""));
	for (const [n, b] of files) put(d, n, b);
	parts[d] = { role, need, bytes: files.reduce((n, [, b]) => n + b.length, 0), files: names, ...more };
	return d;
}

/** A large file, cut in pieces. One read of it gives the hashes and the pieces: the file can change under a build. */
function large(role: Role, need: Need, path: string, more: Partial<Part>): Digest {
	const h = createHash("sha256"), files: string[] = [], chunks: Buffer[] = [], next = join(out, "c", `.new-${process.pid}`);
	let size = 0;
	if (PIECE % CHUNK) throw new Error(`PIECE_KIB must be a multiple of ${CHUNK / 1024}`);
	rmSync(next, { recursive: true, force: true });
	mkdirSync(next, { recursive: true });
	blocks(path, PIECE, (b, i) => {
		h.update(b);
		size += b.length;
		for (let at = 0; at < b.length; at += CHUNK) chunks.push(createHash("sha256").update(b.subarray(at, at + CHUNK)).digest().subarray(0, CHUNK_HASH));
		files.push(pieceName(i, PIECE));
		writeFileSync(join(next, pieceName(i, PIECE)), b);
	});
	const d = h.digest("hex"), to = join(out, "c", d);
	mkdirSync(to, { recursive: true });
	for (const f of files) renameSync(join(next, f), join(to, f));
	rmSync(next, { recursive: true });
	parts[d] = { role, need, bytes: size, files, piece: PIECE, chunks: Buffer.concat(chunks).toString("base64"), tree: sha256(Buffer.concat(chunks)), ...more };
	return d;
}

/** The end of the part of the image that a boot reads, from the image's own header (podos, web/image/build.sh). */
function bootBytes(path: string): number {
	const b = Buffer.alloc(136), fd = openSync(path, "r");
	readSync(fd, b, 0, 136, 0);
	closeSync(fd);
	return b.toString("latin1", 0, 8) === "KWDISTRO" ? Number(b.readBigUInt64LE(24)) : 0;
}

// --- the release -----------------------------------------------------------------

const RUNTIME = ["vm-worker.js", "cpu-worker.js", "codec.wasm"];
const sdkId = readFileSync(join(work, "sdk/id"), "utf8").trim(), runtime = several("runtime", "prompt", join(work, "page"), RUNTIME);
const scripts = readdirSync(join(work, "page")).filter((f) => !RUNTIME.includes(f)).sort(), scriptBytes = scripts.reduce((n, f) => n + statSync(join(work, "page", f)).size, 0);

/** The SDK says what a kernel and a pack expect of each other (js/core/pack.ts). */
const { kernelPackAbi, packAbiId, packAbout } = await import(pathToFileURL(join(work, "sdk/js/core/pack.ts")).href) as {
	kernelPackAbi(b: Uint8Array): string | null; packAbiId(abi: string): string; packAbout(m: WebAssembly.Module): { id: string } | null;
};

/** Translated code for a system: the wasm files in PACKS/ID/, or in PACKS/ itself. One that does not fit the kernel ends the build. */
async function packsOf(id: string, abi: string): Promise<Digest[]> {
	const top = process.env.PACKS, dir = top && (existsSync(join(top, id)) ? join(top, id) : top), out: Digest[] = [];
	if (!dir) return out;
	for (const f of readdirSync(dir).filter((f) => f.endsWith(".wasm")).sort()) {
		const b = readFileSync(join(dir, f)), has = packAbout(await WebAssembly.compile(b))?.id;
		if (has !== abi) throw new Error(`${f}: the pack is for ${has}, and the kernel of ${id} is ${abi}`);
		out.push(one("pack", "offline", f, b, { abi: has }));
	}
	return out;
}

/** The desktop: a directory with desktop.json ({ "module": "main.js", "memoryMiB": 1024 }) and its files. */
let desktop: System["desktop"] = null;
if (process.env.DESKTOP) {
	const dir = process.env.DESKTOP, d = JSON.parse(readFileSync(join(dir, "desktop.json"), "utf8")) as { module: string; memoryMiB: number };
	desktop = { ...d, part: several("desktop", "demand", dir, readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile()).sort()) };
}

/**
 * What setup offers with a system: the features that the build has installed,
 * started and checked with this very image (make-features.ts). FEATURES=all
 * is for that build itself, which needs them before their numbers are there.
 */
function featuresOf(p: Package, layered: Selection[]): System["features"] {
	const file = join(work, "features", `${p.id}.json`), found = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as FeatureResults : null, good = found?.image === p.root.sha256 ? found.features : {};
	if (found && found.image !== p.root.sha256) console.log(`pack: the features of ${p.id} were checked with another image. They are left out.`);
	const none = { bytes: 0, space: 0, seconds: 0 }, out: NonNullable<System["features"]> = {};
	for (const [id, f] of Object.entries(p.features)) {
		const has = good[id]?.of === sourceHash(f) ? good[id] : process.env.FEATURES === "all" ? none : null;
		const { parts: _, ...own } = f;
		if (has && f.needs.every((n) => out[n]) && (f.packages.length || layered.some((s) => s.features.includes(id)))) out[id] = { ...own, packs: [], bytes: has.bytes, space: has.space, seconds: has.seconds };
	}
	return out;
}

/**
 * LAYERS/ID/: what images/systems/features.sh of podos makes for the image of
 * a system. NAME.json names the layers of one selection.
 */
function selectionsOf(p: Package): Selection[] {
	const dir = join(process.env.LAYERS ?? "", p.id), out: Selection[] = [], done = new Map<string, Digest>();
	if (!process.env.LAYERS || !existsSync(dir)) return out;
	for (const f of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
		const s = JSON.parse(readFileSync(join(dir, f), "utf8")) as { schema: string; system: string; base: string; features: string[]; layers: { name: string; sha256: string }[] };
		if (s.schema !== "podos-selection-1") continue;
		// The id of an image ends with the start of the hash of its root.
		if (s.system !== p.id || !p.root.id.endsWith(`-${s.base.slice(0, 16)}`)) throw new Error(`${f}: the layers are for ${s.system} ${s.base.slice(0, 16)}, and the image is ${p.root.id}`);
		const layers = s.layers.map(({ name, sha256: want }) => {
			const d = done.get(name) ?? large("layer", "offline", join(dir, `${name}.erofs`), { title: name });
			if (d !== want) throw new Error(`${name}: not the layer of ${f}`);
			done.set(name, d);
			return d;
		});
		// The names of the page. A layer can have more than they say, such as the emoji.
		const features = Object.entries(p.features).filter(([id, f]) => (f.parts ?? [id]).every((x) => s.features.includes(x))).map(([id]) => id).sort();
		if (!features.length || out.some((x) => x.features.join() === features.join())) throw new Error(`${f}: ${features.length ? "a second selection for" : "no feature of the page for"} ${s.features.join("+")}`);
		out.push({ features, layers, golden: null });
	}
	return out;
}

const systems: Release["systems"] = {}, all = packages();
for (const p of all) {
	const kernelBytes = readFileSync(p.kernel), kernel = one("kernel", "prompt", "unkernel.wasm", kernelBytes), about = kernelPackAbi(kernelBytes), packAbi = about ? packAbiId(about) : "none";
	const image = large("image", "offline", p.image, { first: bootBytes(p.image), title: p.root.id });
	if (image !== p.root.sha256) throw new Error(`${p.id}: the image is not the one of its description`);
	const variant = { width: 32 as const, smp: false }, memoryMiB = Number(process.env.MEMORY_MIB ?? p.system.memoryMiB), diskGiB = Number(process.env.DISK_GIB ?? p.system.diskGiB);
	// What a saved machine depends on beside its kernel: the SDK and its patches, the kernel variant, and the devices that src/session.ts gives it.
	const restoreAbi = `r1-${sha256(JSON.stringify([sdkId, variant, ["net", "vsock", ...p.system.disks]])).slice(0, 16)}`;
	let golden: Digest | null = null, needs = parts[image]!.first!;
	// While make-golden.ts looks if a new one is good, it is not in the usual place.
	const trial = process.env.GOLDEN_TRIAL && join(process.env.GOLDEN_TRIAL, p.id), gdir = trial && existsSync(trial) ? trial : join(work, "golden", p.id), gfile = join(gdir, "golden.bin");
	if (existsSync(gfile) && canBeGolden(p)) {
		const g = JSON.parse(readFileSync(join(gdir, "golden.json"), "utf8")) as { kernel: Digest; abi: string; image: Digest; memoryMiB: number; disk: number; needs?: number };
		if (g.kernel === kernel && g.abi === restoreAbi && g.image === image && g.memoryMiB === memoryMiB) {
			golden = large("golden", "prompt", gfile, { first: g.disk });
			needs = g.needs ?? needs;
		} else console.log(`pack: the golden machine of ${p.id} is from another kernel, SDK, image or size of memory. It is left out.`);
	}
	const packs = about ? await packsOf(p.id, packAbi) : [], selections = selectionsOf(p);
	systems[p.id] = {
		...p.system, kernel, variant, image, golden, packs, runtime, protocol: PROTOCOL, restoreAbi, packAbi, desktop, memoryMiB, diskGiB, features: featuresOf(p, selections), selections,
		firstBytes: scriptBytes + parts[kernel]!.bytes + parts[runtime]!.bytes + (golden ? parts[golden]!.bytes : 0) + needs,
	};
}
const release: Release = { format: 1, title: all.map((p) => p.root.id).join(", "), system: all[0]!.id, systems, parts };
const text = JSON.stringify(release), name = sha256(text);
parseRelease(text);
put(name, "release.json", Buffer.from(text));

// --- the page ----------------------------------------------------------------------

const statics = ["manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png"], place = (f: string) => join(here, f.endsWith("t") ? "page" : "../design/mark", f);
const page = readFileSync(join(here, "page/index.html"), "utf8");

const build = sha256([...scripts.map((f) => `${f} ${sha256(readFileSync(join(work, "page", f)))}`), page, name, ...statics.map((f) => sha256(readFileSync(place(f)))), readFileSync(join(here, "src/sw.ts"), "utf8")].join("\n")).slice(0, 12);
const base = `p/${build}/`;
rmSync(join(out, "p"), { recursive: true, force: true });
mkdirSync(join(out, base), { recursive: true });
for (const f of scripts) cpSync(join(work, "page", f), join(out, base, f));
writeFileSync(join(out, "index.html"), page.replaceAll("%BASE%", base));
for (const f of statics) copyFileSync(place(f), join(out, f));
const shell = ["./", "site.json", "config.json", "releases.json", ...statics, ...scripts.map((f) => base + f), contentPath(name, "release.json")];
const site: Site = { format: 1, build, shell, release: name };
writeFileSync(join(out, "site.json"), `${JSON.stringify(site)}\n`);
// Each publishing puts the earlier releases in here too (deploy/): the page takes the release of a saved file from this list only.
const published: Published = { format: 1, releases: [name], builds: [build], images: Object.fromEntries(Object.values(systems).flatMap((s) => [s.image, ...(s.selections ?? []).map((x) => x.layers.at(-1)!)].map((d) => [d, name]))) };
writeFileSync(join(out, "releases.json"), `${JSON.stringify(published)}\n`);
if (!existsSync(join(out, "config.json"))) writeFileSync(join(out, "config.json"), `${process.env.CONFIG ?? "{}"}\n`);
execFileSync(join(env("NODE_PATH_DIR"), ".bin/esbuild"), [join(here, "src/sw.ts"), "--bundle", "--format=iife", "--minify", "--target=chrome137",
	`--define:SHELL=${JSON.stringify(shell)}`, `--define:BUILD=${JSON.stringify(build)}`, `--outfile=${join(out, "sw.js")}`, "--log-level=warning"]);

// Hosts that read this file (Cloudflare Pages, Netlify) send these headers. For the others, the service worker adds them.
writeFileSync(join(out, "_headers"), `/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
${["p", "c"].map((d) => `/${d}/*\n  Cache-Control: public, max-age=31536000, immutable\n`).join("")}`);
console.log(`pack: build ${build}, release ${name.slice(0, 12)} (${release.title}), ${Object.entries(systems).map(([id, s]) => `${id}: golden ${s.golden ? `${(parts[s.golden]!.bytes / 1e6).toFixed(1)} MB` : "none"}, first start ${(s.firstBytes / 1e6).toFixed(1)} MB`).join("; ")}`);

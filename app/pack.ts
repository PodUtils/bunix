// SPDX-License-Identifier: 0BSD
// Put the site together from the parts that build.sh made. Each large file
// goes into a directory with a name from its content, so a host can let the
// browsers keep it for ever, and an old version can stay next to a new one.
//
//   index.html sw.js site.json config.json ...   ask the server each time
//   p/BUILD/   the scripts of the page
//   k/HASH/    the kernel
//   i/HASH/    the image in parts, and image.json
//   g/HASH/    the golden machine in parts
//   d/HASH/    the desktop, if the build has it
//   a/HASH/    translated code, if the build has it

import { createHash } from "node:crypto";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { partName } from "./src/parts.ts";
import type { Golden, Parts, Site } from "./src/site.ts";

const env = (k: string) => process.env[k] ?? (() => { throw new Error(`set ${k}`); })();
const here = import.meta.dirname, work = env("WORK"), out = env("OUT");
/** Free hosts take files of 25 MB (Cloudflare Pages) to 100 MB (GitHub Pages). */
const PART = Number(process.env.PART_MIB ?? 16) * 1048576;
const MEMORY = Number(process.env.MEMORY_MIB ?? 384), DISK_GIB = Number(process.env.DISK_GIB ?? 32);

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

function sha256File(path: string): string {
	const h = createHash("sha256"), fd = openSync(path, "r"), b = Buffer.alloc(1 << 20);
	for (let n; (n = readSync(fd, b, 0, b.length, null)) > 0;) h.update(b.subarray(0, n));
	closeSync(fd);
	return h.digest("hex");
}

/** Cut `path` into parts in out/KIND/HASH. */
function cut(kind: string, path: string): Parts {
	const hash = sha256File(path), dir = `${kind}/${hash.slice(0, 16)}`, size = statSync(path).size;
	const parts: Parts = { dir, size, part: PART, sha256: hash };
	if (existsSync(join(out, dir, "done"))) return parts;
	rmSync(join(out, dir), { recursive: true, force: true });
	mkdirSync(join(out, dir), { recursive: true });
	const fd = openSync(path, "r"), b = Buffer.alloc(PART);
	for (let i = 0, at = 0; at < size; i++) {
		let n = 0;
		while (n < PART && at < size) {
			const k = readSync(fd, b, n, PART - n, at);
			n += k;
			at += k;
		}
		writeFileSync(join(out, dir, partName(i)), b.subarray(0, n));
	}
	closeSync(fd);
	writeFileSync(join(out, dir, "done"), `${size} ${PART}\n`);
	return parts;
}

/** The end of the part of the image that a boot reads, from the image's own header (web/image/build.sh). */
function bootBytes(path: string): number {
	const b = Buffer.alloc(136), fd = openSync(path, "r");
	readSync(fd, b, 0, 136, 0);
	closeSync(fd);
	return b.toString("latin1", 0, 8) === "KWDISTRO" ? Number(b.readBigUInt64LE(24)) : 0;
}

// --- the large files -----------------------------------------------------------

const kernel = readFileSync(env("UNKERNEL_WASM")), kernelHash = sha256(kernel), sdkId = readFileSync(join(work, "sdk/id"), "utf8").trim();
const kernelDir = `k/${kernelHash.slice(0, 16)}`;
mkdirSync(join(out, kernelDir), { recursive: true });
writeFileSync(join(out, kernelDir, "unkernel.wasm"), kernel);

const imageFile = env("IMAGE"), side = (ext: string) => readFileSync(imageFile.replace(/\.erofs$/, ext), "utf8").trim();
const image: Site["image"] = { ...cut("i", imageFile), id: side(".id"), boot: bootBytes(imageFile) };
writeFileSync(join(out, image.dir, "image.json"), `${JSON.stringify(image)}\n`);

const kernelId = `${kernelHash.slice(0, 16)}-${sdkId}`;
/** Bytes of the image that a first start reads before the prompt. */
let golden: Golden | null = null, needs = image.boot;
const gfile = join(work, "golden/golden.bin");
if (existsSync(gfile)) {
	const g = JSON.parse(readFileSync(join(work, "golden/golden.json"), "utf8")) as { kernelId: string; image: string; memoryMiB: number; disk: number; needs?: number };
	if (g.kernelId === kernelId && g.image === image.sha256 && g.memoryMiB === MEMORY) [golden, needs] = [{ ...cut("g", gfile), disk: g.disk }, g.needs ?? image.boot];
	else console.log("pack: the golden machine is from another kernel, image or size of memory. It is left out.");
}

/** The desktop part: a directory with desktop.json ({ "module": "main.js", "memoryMiB": 1024 }) and its files. */
let desktop: Site["desktop"] = null;
if (process.env.DESKTOP) {
	const from = process.env.DESKTOP, d = JSON.parse(readFileSync(join(from, "desktop.json"), "utf8")) as { module: string; memoryMiB: number };
	const hash = sha256((readdirSync(from, { recursive: true }) as string[]).sort().filter((f) => statSync(join(from, f)).isFile()).map((f) => f + sha256File(join(from, f))).join()).slice(0, 16);
	rmSync(join(out, "d"), { recursive: true, force: true });
	cpSync(from, join(out, `d/${hash}`), { recursive: true });
	desktop = { module: `d/${hash}/${d.module}`, memoryMiB: d.memoryMiB };
}

/** Translated code: a directory of wasm files (aot/). */
const packs: NonNullable<Site["packs"]> = [];
rmSync(join(out, "a"), { recursive: true, force: true });
if (process.env.PACKS) for (const f of readdirSync(process.env.PACKS).filter((f) => f.endsWith(".wasm")).sort()) {
	const b = readFileSync(join(process.env.PACKS, f)), dir = `a/${sha256(b).slice(0, 16)}`;
	mkdirSync(join(out, dir), { recursive: true });
	writeFileSync(join(out, dir, f), b);
	packs.push({ url: `${dir}/${f}`, bytes: b.length });
}

// --- the page --------------------------------------------------------------------

const scripts = readdirSync(join(work, "page")).sort();
const page = readFileSync(join(here, "page/index.html"), "utf8");
const cmdline = side(".cmdline");
const statics = ["manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png"];
const build = sha256(scripts.map((f) => sha256(readFileSync(join(work, "page", f)))).join() + page + kernelId + image.sha256 + golden?.sha256 + desktop?.module + packs.map((p) => p.url).join() + cmdline
	+ statics.map((f) => sha256(readFileSync(join(here, "page", f)))).join() + readFileSync(join(here, "src/sw.ts"), "utf8")).slice(0, 12);
const base = `p/${build}/`;
rmSync(join(out, "p"), { recursive: true, force: true });
cpSync(join(work, "page"), join(out, base), { recursive: true });
writeFileSync(join(out, "index.html"), page.replaceAll("%BASE%", base));
for (const f of statics) copyFileSync(join(here, "page", f), join(out, f));

const shell = ["./", "site.json", "config.json", ...statics, ...scripts.map((f) => base + f)];
const scriptBytes = scripts.reduce((n, f) => n + statSync(join(work, "page", f)).size, 0);
const site: Site = {
	version: 1, build, shell, kernel: { url: `${kernelDir}/unkernel.wasm`, bytes: kernel.length, id: kernelId },
	image, golden, desktop, packs, cmdline, memoryMiB: MEMORY, diskGiB: DISK_GIB,
	firstBytes: scriptBytes + kernel.length + packs.reduce((n, p) => n + p.bytes, 0) + (golden ? golden.size : 0) + needs,
};
writeFileSync(join(out, "site.json"), `${JSON.stringify(site)}\n`);
if (!existsSync(join(out, "config.json"))) writeFileSync(join(out, "config.json"), `${process.env.CONFIG ?? "{}"}\n`);
execFileSync(join(env("NODE_PATH_DIR"), ".bin/esbuild"), [join(here, "src/sw.ts"), "--bundle", "--format=iife", "--minify", "--target=chrome137",
	`--define:SHELL=${JSON.stringify(shell)}`, `--define:BUILD=${JSON.stringify(build)}`, `--outfile=${join(out, "sw.js")}`, "--log-level=warning"]);

// Hosts that read this file (Cloudflare Pages, Netlify) send these headers. For the others, the service worker adds them.
writeFileSync(join(out, "_headers"), `/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
${["p", "k", "i", "g", "d", "a"].map((d) => `/${d}/*\n  Cache-Control: public, max-age=31536000, immutable\n`).join("")}`);
console.log(`pack: build ${build}, kernel ${kernelId}, image ${image.id}, golden ${golden ? `${(golden.size / 1e6).toFixed(1)} MB` : "none"}`);

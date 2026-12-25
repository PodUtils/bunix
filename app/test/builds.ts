// SPDX-License-Identifier: 0BSD
// More builds of the site for one test, and a server that goes from one to
// the other, as a deployment does.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Release, System } from "../src/release.ts";
import type { Site } from "../src/site.ts";
import type { Bench } from "./case.ts";
import { need } from "./chrome.ts";

export function readSite(dir: string): { site: Site; release: Release; system: System } {
	const site = JSON.parse(readFileSync(join(dir, "site.json"), "utf8")) as Site, release = JSON.parse(readFileSync(join(dir, `c/${site.release}/release.json`), "utf8")) as Release;
	return { site, release, system: release.systems[release.system]! };
}

/** The part of the page that opens a desktop, as build.sh made it: a site with a layer of a desktop needs it. */
const desktop = (): Record<string, string> => {
	const part = join(process.env.WORK ?? "", "desktop/part");
	return process.env.LAYERS && !process.env.DESKTOP && existsSync(part) ? { DESKTOP: part } : {};
};

/** Pack a site into `out`, with the same inputs as the one of the test but for `env`. */
export function pack(out: string, env: Record<string, string>): string {
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out);
	execFileSync(process.execPath, [join(import.meta.dirname, "../pack.ts")], { env: { ...process.env, ...desktop(), OUT: out, ...env }, stdio: "pipe" });
	return out;
}

/** A build with a kernel of the same program and another hash: it has nothing of the old kernel. */
export function otherKernel(out: string): string {
	const wasm = `${out}.wasm`;
	// A section that no engine reads.
	writeFileSync(wasm, Buffer.concat([readFileSync(need("UNKERNEL_WASM")), Buffer.from([0, 5, 4]), Buffer.from("test")]));
	try {
		return pack(out, { UNKERNEL_WASM: wasm, PACKS: "" });
	} finally {
		rmSync(wasm);
	}
}

/** A build with an image of the same files and another hash. */
export function otherImage(out: string): string {
	const from = need("IMAGE"), to = `${out}.erofs`, about = (f: string) => f.replace(/\.[^.]+$/, ".json"), d = JSON.parse(readFileSync(about(from), "utf8")) as { root: { sha256: string; size: number } };
	copyFileSync(from, to);
	appendFileSync(to, Buffer.alloc(4096));
	Object.assign(d.root, { sha256: createHash("sha256").update(readFileSync(to)).digest("hex"), size: statSync(to).size });
	writeFileSync(about(to), JSON.stringify(d));
	try {
		return pack(out, { IMAGE: to });
	} finally {
		for (const f of [to, about(to)]) rmSync(f);
	}
}

/** The site under test becomes a link that a test can turn to another build, at the same address. */
export class Switch {
	#x: Bench;
	#link: string;
	#now: string;
	#begun = false;

	constructor(x: Bench, now: string) {
		this.#x = x;
		this.#link = `${x.dir}-site`;
		this.#now = now;
	}

	async to(dir: string): Promise<void> {
		this.#now = dir;
		rmSync(this.#link, { force: true });
		symlinkSync(dir, this.#link, "junction");
		if (this.#begun) return;
		this.#begun = true;
		const { s } = this.#x, { port } = s;
		await s.stop();
		(s as { dir: string }).dir = this.#link;
		await s.start(port);
	}

	has(file: string): boolean {
		return existsSync(join(this.#now, file));
	}

	end(): void {
		rmSync(this.#link, { force: true });
	}
}

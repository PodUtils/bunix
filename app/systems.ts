// SPDX-License-Identifier: 0BSD
// Reads the system packages of a build (systems/README.md). SYSTEMS is a list
// of directories with ":" between them; the first one is what a new user gets.

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Contract, System } from "./src/release.ts";

export interface Package {
	id: string;
	dir: string;
	image: string;
	kernel: string;
	cmdline: string;
	imageTitle: string;
	contract: Contract;
	/** Scripts that only the build of the golden machine uses. */
	build: { settled?: string; strip?: string; cached?: string; warm?: string };
	json: Pick<System, "title" | "family" | "guest" | "disks" | "abilities" | "cpus" | "memoryMiB" | "diskGiB">;
}

const OPS = ["about", "before", "after", "restored", "identity", "off", "restart"] as const, NEEDED = ["about", "off", "restart"];

export function packages(): Package[] {
	const dirs = (process.env.SYSTEMS ?? join(import.meta.dirname, "systems/debian")).split(":").filter(Boolean);
	return dirs.map((dir) => {
		const { format, id, image, kernel, ...json } = JSON.parse(readFileSync(join(dir, "system.json"), "utf8")) as Package["json"] & { format: number; id: string; image?: string; kernel?: string };
		if (format !== 1 || !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${dir}: bad system.json`);
		const script = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
		const big = id.toUpperCase().replaceAll("-", "_"), at = (p: string | undefined) => p && (isAbsolute(p) ? p : join(dir, p));
		const imageFile = process.env[`IMAGE_${big}`] ?? at(image) ?? process.env.IMAGE, kernelFile = process.env[`KERNEL_${big}`] ?? at(kernel) ?? process.env.UNKERNEL_WASM;
		if (!imageFile || !kernelFile) throw new Error(`${id}: set IMAGE_${big} (or IMAGE) and UNKERNEL_WASM`);
		const ops = Object.fromEntries(OPS.flatMap((o) => { const s = script(`ops/${o}.sh`); return s ? [[o, s]] : []; })) as unknown as Contract["ops"];
		for (const o of NEEDED) if (!(o in ops)) throw new Error(`${id}: ops/${o}.sh is missing`);
		const side = (ext: string) => readFileSync(imageFile.replace(/\.[^.]+$/, ext), "utf8").trim(), agent = script("ops/agent.sh");
		return {
			id, dir, image: imageFile, kernel: kernelFile, cmdline: side(".cmdline"), imageTitle: side(".id"), json,
			contract: { version: 1, shell: ["/bin/sh", "-c"], ops, ...(agent ? { agent } : {}) },
			build: { settled: script("build/settled.sh"), strip: script("build/strip.sh"), cached: script("build/cached.sh"), warm: script("build/warm.sh") },
		};
	});
}

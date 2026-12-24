// SPDX-License-Identifier: 0BSD
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { Options } from "../../../app/serve.ts";

export const checkpointWorker = "/tools/slow-checkpoint.js";

/** Serve the test worker from the same origin without changing the built site. */
export function checkpointSite(delayMs: number): Options {
	return workerSite("slow-checkpoint.ts", checkpointWorker, { SAVE_DELAY_MS: String(delayMs) });
}

export function workerSite(entry: string, url: string, define: Record<string, string> = {}): Options {
	const work = process.env.WORK ?? resolve(import.meta.dirname, "../../../app/.work");
	// The browser test archive contains the built workers without their source SDK.
	const bytes = !Object.keys(define).length && !existsSync(join(work, "sdk/js"))
		? readFileSync(join(work, url))
		: buildWorker(work, entry, define);

	return { first(_req, res, path) {
		if (path !== url) return false;
		res.writeHead(200, {
			"content-type": "text/javascript", "cache-control": "no-store",
			"cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin",
		});
		res.end(bytes);
		return true;
	} };
}

function buildWorker(work: string, entry: string, define: Record<string, string>): Uint8Array {
	const root = resolve(import.meta.dirname, "../../..");
	const modules = process.env.NODE_PATH_DIR ?? join(root, "node_modules");
	const { buildSync } = createRequire(import.meta.url)(join(modules, "esbuild")) as typeof import("esbuild");
	const bundle = buildSync({
		entryPoints: [join(import.meta.dirname, entry)],
		bundle: true, minify: true, write: false, format: "esm", platform: "browser", target: "chrome137",
		alias: { "unkernel-sdk": resolve(work, "sdk/js") }, external: ["node:*"],
		define,
	});
	return bundle.outputFiles[0]!.contents;
}

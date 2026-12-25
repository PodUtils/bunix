// SPDX-License-Identifier: 0BSD
// node app/test/storage/edge-accept.ts [built-site]

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.platform !== "win32") throw new Error("Run this check on Windows with Edge.");
const root = resolve(import.meta.dirname, "../../.."), site = resolve(process.argv[2] ?? process.env.OUT ?? join(root, "app/dist"));
if (!existsSync(join(site, "site.json"))) throw new Error(`The built site must contain site.json: ${site}`);
const exe = process.env.CHROME ?? [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]
	.filter((s): s is string => !!s)
	.map((d) => join(d, "Microsoft", "Edge", "Application", "msedge.exe"))
	.find((p) => existsSync(p));
if (!exe) throw new Error("Set CHROME to the Edge executable.");
const work = mkdtempSync(join(tmpdir(), "bunix-edge-")), failed: string[] = [];
try {
	const cases = [
		["edge-drive.ts"],
		["storage.ts", "folder", "copy"],
		["in-place.ts", "8"],
	];
	for (const args of cases) {
		const [file, ...rest] = args;
		const result = spawnSync(process.execPath, [join(import.meta.dirname, file!), ...rest], {
			cwd: root, stdio: "inherit", encoding: "utf8",
			env: { ...process.env, OUT: site, NODE_PATH_DIR: join(root, "node_modules"), TEST_WORK: work, CHROME: exe, BUNIX_EDGE_FOLDER_TEST: file === "edge-drive.ts" ? "0" : "1" },
		});
		if (result.error || result.status !== 0) failed.push(`${args.join(" ")}: ${result.error?.message ?? result.status ?? result.signal}`);
	}
} finally {
	rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (failed.length) throw new Error(failed.join("\n"));
console.log("Edge passed the permission, native folder, two-profile copy and file-backed Linux tests.");

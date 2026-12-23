// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Disk } from "./pc-drive.ts";

const sdk = resolve(process.env.WORK ?? resolve(import.meta.dirname, "../../.work"), "sdk/js/core/fs.ts");
registerHooks({ resolve(id, context, next) {
	return id === "unkernel-sdk/core/fs.ts" ? { url: pathToFileURL(sdk).href, shortCircuit: true } : next(id, context);
} });
const { PcFolder } = await import("../../src/pc-fs.ts");

test("a writer close returns ENOSPC when publication fails and keeps the original file", async () => {
	const disk = new Disk(false), reports: string[] = [];
	const fs = new PcFolder({ onTrouble: (e) => reports.push(e.path) });
	await fs.connect(disk.handle(disk.root) as unknown as FileSystemDirectoryHandle);
	const f = await fs.open("/a", { read: true, write: true, truncate: true, append: false });
	await f.write!(0, new TextEncoder().encode("replacement"));
	const call = disk.call.bind(disk);
	disk.call = (handle, api, body) => {
		if (api === "close") return Promise.reject(new DOMException("full", "QuotaExceededError"));
		return call(handle, api, body);
	};
	await assert.rejects(async () => f.close!(), { code: "ENOSPC" });
	assert.equal(disk.image().a, "abcdef");
	assert.deepEqual(reports, ["/a"]);
	assert.deepEqual(fs.waiting, ["/a"]);
	await assert.rejects(fs.rename("/a", "/guard"), { code: "ENOSPC" });
	assert.equal(disk.image().guard, "leave me alone");
});

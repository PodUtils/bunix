// SPDX-License-Identifier: 0BSD
// Make a private base for recovery tests from the trusted set5 Debian image.
// Extra bytes after the filesystem change its digest and leave its files intact.
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { appendFile, copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [image, dir, ...layers] = process.argv.slice(2);
if (!image || !dir) throw new Error("Give the set5 Debian image and a new fixture directory. Optional layer files follow in mount order.");
await mkdir(dir);
const volumes = [];
for (const [index, source] of [image, ...layers].entries()) {
	const file = join(dir, String(index));
	await copyFile(source, file, constants.COPYFILE_FICLONE);
	if (index === 0) await appendFile(file, Buffer.alloc(4096));
	const hash = createHash("sha256");
	for await (const bytes of createReadStream(file)) hash.update(bytes);
	volumes.push({ bytes: (await stat(file)).size, sha256: hash.digest("hex") });
}
const info = { ok: true, arch: "arm64", id: "debian", title: "Debian recovery fixture", version: "13", layers: volumes };
await writeFile(join(dir, "result.json"), JSON.stringify(info));

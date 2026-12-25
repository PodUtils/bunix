// SPDX-License-Identifier: 0BSD
// Make a private base for recovery tests from the trusted set5 Debian image.
// Extra bytes after the filesystem change its digest and leave its files intact.
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { appendFile, copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [image, dir] = process.argv.slice(2);
if (!image || !dir) throw new Error("Give the set5 Debian image and a new fixture directory.");
await mkdir(dir);
const base = join(dir, "0");
await copyFile(image, base, constants.COPYFILE_FICLONE);
await appendFile(base, Buffer.alloc(4096));
const hash = createHash("sha256");
for await (const bytes of createReadStream(base)) hash.update(bytes);
const volume = { bytes: (await stat(base)).size, sha256: hash.digest("hex") };
const info = { ok: true, arch: "arm64", id: "debian", title: "Debian recovery fixture", version: "13", layers: [volume] };
await writeFile(join(dir, "result.json"), JSON.stringify(info));

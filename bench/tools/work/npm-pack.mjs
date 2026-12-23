// SPDX-License-Identifier: 0BSD
// Fetch the npm packages of npm.txt and make the files of registry.mjs:
//
//   node npm-pack.mjs npm.txt OUT
//
// A line of npm.txt has the name, the version and the integrity value.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [list, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const packuments = {};
for (const line of readFileSync(list, "utf8").split("\n").filter((l) => l && !l.startsWith("#"))) {
	const [name, version, integrity] = line.split(" ");
	const file = `${name.split("/").pop()}-${version}.tgz`;
	const path = join(out, file);
	if (!existsSync(path)) {
		const r = await fetch(`https://registry.npmjs.org/${name}/-/${file}`);
		if (!r.ok) throw new Error(`${name}: ${r.status}`);
		writeFileSync(path, Buffer.from(await r.arrayBuffer()));
	}
	const data = readFileSync(path);
	if (`sha512-${createHash("sha512").update(data).digest("base64")}` !== integrity) throw new Error(`${file} has a false hash`);
	const entries = execFileSync("tar", ["-tzf", path], { encoding: "utf8" }).split("\n");
	const main = entries.find((e) => /^[^/]+\/package\.json$/.test(e));
	const meta = JSON.parse(execFileSync("tar", ["-xzOf", path, main], { encoding: "utf8" }));
	const p = (packuments[name] ??= { name, "dist-tags": {}, versions: {} });
	p.versions[version] = { ...meta, dist: { tarball: `http://127.0.0.1:4873/${name}/-/${file}`, integrity } };
	p["dist-tags"].latest = version;
}
for (const [name, p] of Object.entries(packuments)) writeFileSync(join(out, `${name.replaceAll("/", "+")}.json`), JSON.stringify(p));

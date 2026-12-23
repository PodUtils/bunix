// SPDX-License-Identifier: 0BSD
// Make a small package archive for the tests: some packages of Debian 13
// without dependencies, from the official archive, each checked by its hash.
//   DEBS=directory node test/debs.ts [COUNT]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { need } from "./chrome.ts";

const dir = need("DEBS"), count = Number(process.argv[2] ?? 24), site = "https://deb.debian.org/debian";
const get = async (u: string) => {
	const r = await fetch(`${site}/${u}`);
	if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
	return Buffer.from(await r.arrayBuffer());
};
mkdirSync(dir, { recursive: true });
const list = execFileSync("xz", ["-dc"], { input: await get("dists/trixie/main/binary-arm64/Packages.xz"), maxBuffer: 1 << 30 }).toString();
const field = (p: string, f: string) => new RegExp(`^${f}: (.*)$`, "m").exec(p)?.[1] ?? "";
const good = list.split("\n\n").filter((p) => field(p, "Architecture") === "all" && !/^(Pre-Depends|Depends|Conflicts|Breaks|Provides|Replaces|Recommends):/m.test(p)
	&& /^(doc|text|misc|games|fonts)$/.test(field(p, "Section")) && Number(field(p, "Size")) < 60_000 && Number(field(p, "Installed-Size")) > 20);
const pick = good.filter((_, i) => i % Math.max(1, Math.floor(good.length / count)) === 0).slice(0, count);
const out: string[] = [];
for (const p of pick) {
	const name = `${field(p, "Package")}.deb`, file = join(dir, name);
	if (!existsSync(file)) {
		const b = await get(field(p, "Filename"));
		if (createHash("sha256").update(b).digest("hex") !== field(p, "SHA256")) throw new Error(`${name}: the hash is wrong`);
		writeFileSync(file, b);
	}
	out.push(p.replace(/^Filename: .*$/m, `Filename: ./${name}`));
}
writeFileSync(join(dir, "Packages"), `${out.join("\n\n")}\n\n`);
writeFileSync(join(dir, "names.json"), JSON.stringify(pick.map((p) => field(p, "Package"))));
console.log(`debs: ${pick.length} packages in ${dir}: ${pick.map((p) => field(p, "Package")).join(" ")}`);

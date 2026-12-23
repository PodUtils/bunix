// SPDX-License-Identifier: 0BSD
// A job of the set "unseen": no pack is made from it. The answer is known.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const dir = process.argv[2];
const functions = new Map();
let tokens = 0;
for (const f of readdirSync(dir).filter((n) => /\.[ch]$/.test(n)).sort()) {
	const text = readFileSync(join(dir, f), "latin1");
	const bare = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/"(?:\\.|[^"\\\n])*"/g, '""');
	for (const [word] of bare.matchAll(/[A-Za-z_]\w*|\d+|[^\s\w]/g)) {
		tokens++;
		if (/^[A-Za-z_]\w{2,}$/.test(word)) functions.set(word, (functions.get(word) ?? 0) + 1);
	}
}
const names = [...functions].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1));
const tree = {};
for (const [name, n] of names) {
	let at = tree;
	for (const c of name) at = at[c] ??= {};
	at.$ = n;
}
const json = JSON.stringify(tree);
const back = JSON.parse(gunzipSync(gzipSync(json)).toString());
const depth = (t) => 1 + Math.max(0, ...Object.values(t).filter((v) => typeof v === "object").map(depth));
let x = 1n;
for (let i = 1n; i <= 1500n; i++) x *= i;
const hash = createHash("sha256").update(JSON.stringify(back)).update(x.toString()).digest("hex").slice(0, 16);
console.log(hash, tokens, names.length, depth(back), names[0].join(":"));

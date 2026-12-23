// SPDX-License-Identifier: 0BSD
// Make the input files of the checks: `node inputs.mjs DIR`. A fixed seed
// gives the same bytes on each machine. inputs.sha256 pins the result.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

function random(seed) {
	let x = seed >>> 0 || 1;
	return () => {
		x ^= x << 13;
		x >>>= 0;
		x ^= x >>> 17;
		x ^= x << 5;
		x >>>= 0;
		return x;
	};
}

/** Lines of 1 to 8 words of 3 to 10 letters. Few letters are frequent, as in text. */
function text(bytes, seed) {
	const next = random(seed);
	const letters = "eeeeeetttaaaooiinnsshhrrddlluucmwfgypbvkjxqz";
	const out = Buffer.alloc(bytes);
	let at = 0;
	while (at < bytes) {
		for (let words = 1 + (next() % 8); words > 0 && at < bytes; words--) {
			for (let len = 3 + (next() % 8); len > 0 && at < bytes; len--)
				out[at++] = letters.charCodeAt((next() >>> 8) % letters.length);
			if (at < bytes) out[at++] = words > 1 ? 32 : 10;
		}
	}
	out[bytes - 1] = 10;
	return out;
}

const dir = process.argv[2];
if (!dir) {
	console.error("usage: node inputs.mjs DIR");
	process.exit(64);
}
mkdirSync(dir, { recursive: true });
const files = { "lines.txt": [8_000_000, 11], "data.txt": [48_000_000, 22], "zip.txt": [16_000_000, 33] };
let sums = "";
for (const [name, [bytes, seed]] of Object.entries(files)) {
	const data = text(bytes, seed);
	writeFileSync(`${dir}/${name}`, data);
	sums += `${createHash("sha256").update(data).digest("hex")}  ${name}\n`;
}
const pin = new URL("inputs.sha256", import.meta.url);
let want = null;
try {
	want = readFileSync(pin, "utf8");
} catch {}
if (want === null) writeFileSync(pin, sums);
else if (want !== sums) {
	console.error(`inputs: the files differ from inputs.sha256\n${sums}`);
	process.exit(1);
}

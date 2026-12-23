// SPDX-License-Identifier: 0BSD
// Make the sources of the check "cc": `node build17.mjs DIR`. They are the 17
// C files of podvm, experiments/504-unkernel-prove.sh, byte for byte, so that
// our numbers compare with its record. The hash at the end proves it.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const PODVM = "92783ca64fd341b6bee2e9651de08db80ebb339cdcbc2bed2182d0edd56f16aa";
const dir = process.argv[2];
if (!dir) {
	console.error("usage: node build17.mjs DIR");
	process.exit(64);
}
const N = 15;
const each = (f) => Array.from({ length: N }, (_, i) => f(i + 1)).join("");
const module = readFileSync(new URL("build17-module.c.in", import.meta.url), "utf8");
const runs = `#include "common.h"\n#include <stdio.h>\nstatic const run_fn runs[NMOD] = {${each((i) => ` mod${i}_run,`)} };\n`;
const out = {
	"common.h": `#ifndef COMMON_H
#define COMMON_H
#include <stddef.h>
#define NMOD 15
typedef unsigned long (*run_fn)(unsigned seed);
${each((i) => `unsigned long mod${i}_run(unsigned seed);\n`)}#endif
`,
	"main.c": `${runs}int main(void) {
	unsigned long s = 0;
	for (int i = 0; i < NMOD; i++) s = s * 1000003u + runs[i](7u + (unsigned)i);
	printf("%lx\\n", s);
	return 0;
}
`,
	"test.c": `${runs}int main(void) {
	for (int i = 0; i < NMOD; i++) {
		unsigned long a = runs[i](11u), b = runs[i](11u);
		if (!a || a != b) { printf("FAIL module %d\\n", i + 1); return 1; }
	}
	puts("test ok");
	return 0;
}
`,
	Makefile: `CFLAGS = -O2 -Wall
MODS =${each((i) => ` m${i}.o`)}
all: app t
app: main.o $(MODS)
	$(CC) -o $@ main.o $(MODS) -lz -lcrypto
t: test.o $(MODS)
	$(CC) -o $@ test.o $(MODS) -lz -lcrypto
%.o: %.c common.h
	$(CC) $(CFLAGS) -c $<
clean:
	rm -f *.o app t
`,
};
for (let i = 1; i <= N; i++) out[`m${i}.c`] = module.replaceAll("@I@", String(i));
mkdirSync(dir, { recursive: true });
const h = createHash("sha256");
for (const name of Object.keys(out).sort()) {
	writeFileSync(`${dir}/${name}`, out[name]);
	h.update(out[name]);
}
const got = h.digest("hex");
if (got !== PODVM) {
	console.error(`build17: the sources differ from those of podvm (${got})`);
	process.exit(1);
}

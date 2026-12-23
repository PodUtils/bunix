// SPDX-License-Identifier: 0BSD
// A test that cannot fail is no test. This program puts one known fault at a
// time into a copy of the sources, builds the site from it, and runs the case
// that must find the fault. It fails if a case passes.
//   node test/plant.ts [NUMBER...]      (the variables of build.sh, and TEST_WORK, DEBS)

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { need } from "./chrome.ts";

interface Fault {
	what: string;
	file: string;
	from: string;
	to: string;
	/** The test that must fail, and what it must say. */
	test: string[];
	says: RegExp;
}

const FAULTS: Fault[] = [
	{ what: "the copy of the golden machine keeps its empty identity", file: "app/src/session.ts", from: "await m.exec(`${SNAPSHOT} new`)", to: "await m.exec('systemctl start serial-getty@hvc0')", test: ["e2e.ts", "first"], says: /FAIL first/ },
	{ what: "the disk of the golden machine gets another generation", file: "app/src/disks.ts", from: "gen: disk.gen, size", to: "gen: disk.gen + 1, size", test: ["e2e.ts", "first"], says: /uses the golden machine/ },
	{ what: "the check does not look for JSPI", file: "app/src/checks.ts", from: "else if (!f.jspi) {", to: "else if (!f.jspi && f.hasDisk && !f.hasDisk) {", test: ["limits.ts", "edge"], says: /FAIL edge/ },
	{ what: "a second tab does not look at the lock", file: "app/src/claim.ts", from: "return Claim.#hold({ ifAvailable: true }", to: "return Claim.#hold({ mode: \"shared\" }", test: ["e2e.ts", "tabs"], says: /FAIL tabs/ },
	{ what: "the check of a saved machine does not compare the hashes", file: "app/src/pack-check.ts", from: "!checkRecord(c, io, r, PACK_SEED) || ", to: "", test: ["e2e.ts", "files"], says: /notice for one changed byte|FAIL files/ },
	{ what: "the service worker does not add the headers", file: "app/src/sw.ts", from: "headers.set(\"cross-origin-embedder-policy\", \"require-corp\");", to: "", test: ["limits.ts", "headers"], says: /adds the headers/ },
	{ what: "a machine that works is put to sleep", file: "app/src/session.ts", from: "|| s.sessions || s.quietSince === null) return;", to: ") return;\n\t\ts.quietSince = 0;", test: ["e2e.ts", "job"], says: /does not sleep|FAIL job/ },
	{ what: "the disk loses one write in 700", file: "app/src/disks.ts", from: "class DataDisk extends SegDevice implements HostDisk {", to: "let writes = 0;\nclass DataDisk extends SegDevice implements HostDisk {\n\toverride write(off: number, views: Uint8Array[]) { if (++writes % 700 === 0) return; return super.write(off, views); }", test: ["survive.ts", "tab", "6"], says: /FAIL survive/ },
	{ what: "the snapshot is used without a look at the disks", file: "mem/src/guard.ts", from: "const why = disksDiffer(meta.disks, now.disks);", to: "const why = null;", test: ["survive.ts", "tab", "8"], says: /FAIL survive/ },
	{ what: "a full drive is not reported", file: "app/src/menu.ts", from: "else if (r.type === \"space\") {", to: "else if (r.type === \"space\" && r.state === \"ok\") {", test: ["limits.ts", "full"], says: /almost full/ },
];

const here = import.meta.dirname, repo = join(here, "../.."), work = need("WORK"), root = join(need("TEST_WORK"), "plant");
const want = process.argv.slice(2).map(Number);
let bad = 0;
for (const [i, f] of FAULTS.entries()) {
	if (want.length && !want.includes(i + 1)) continue;
	rmSync(root, { recursive: true, force: true });
	mkdirSync(join(root, "work"), { recursive: true });
	for (const part of ["app", "desktop", "disk", "mem", "net", "sdk"]) cpSync(join(repo, part), join(root, part), { recursive: true, filter: (p) => !/\/(node_modules|\.work|dist)$/.test(p) });
	symlinkSync(need("NODE_PATH_DIR"), join(root, "node_modules"));
	for (const n of ["sdk", "codec.wasm", "golden"]) symlinkSync(join(work, n), join(root, "work", n));
	const file = join(root, f.file), text = readFileSync(file, "utf8");
	if (text.split(f.from).length !== 2) throw new Error(`fault ${i + 1}: the text is not once in ${f.file}`);
	writeFileSync(file, text.replace(f.from, () => f.to));
	const env = { ...process.env, WORK: join(root, "work"), OUT: join(root, "site") };
	for (const step of ["page", "tests"]) {
		const b = spawnSync("sh", [join(root, "app/build.sh"), step], { env, encoding: "utf8" });
		if (b.status) throw new Error(`fault ${i + 1}: the build failed\n${b.stdout}${b.stderr}`);
	}
	const t = spawnSync(process.execPath, [join(root, "app/test", f.test[0]!), ...f.test.slice(1)], { env, encoding: "utf8", timeout: 900_000, maxBuffer: 1 << 28 });
	const found = t.status === 1 && f.says.test(t.stdout);
	if (!found) bad++;
	const why = t.stdout.split("\n").find((l) => l.startsWith("FAIL"))?.slice(0, 160) ?? `exit ${t.status}`;
	console.log(`${found ? "found" : "NOT FOUND"} ${i + 1}. ${f.what}: ${f.test.slice(1).join(" ")}: ${why}`);
}
rmSync(root, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

// SPDX-License-Identifier: 0BSD
// A test that cannot fail is no test. This program puts one known fault at a
// time into a copy of the sources, builds the site from it, and runs the case
// that must find the fault. It fails if a case passes.
//   node test/plant.ts [NUMBER...]      (the variables of build.sh, TEST_WORK, and DEBS of debs.ts)
//   node test/plant.ts --list           the numbers, and what each fault is
// night.yml runs all of them each night.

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

const e2e = (c: string) => ["e2e.ts", c], limits = (c: string) => ["limits.ts", c], unit = (c: string) => [`unit/${c}.test.ts`];
const FAULTS: Fault[] = [
	{ what: "the copy of the golden machine keeps its empty identity", file: "app/src/session.ts", from: "await this.#ops.identity(this.record.mac);", to: "", test: e2e("first"), says: /FAIL first/ },
	{ what: "the disk of the golden machine is written before its memory is used", file: "app/src/disks.ts", from: "await importDisk(d, r.disk(), { machine: x.machine });", to: "await importDisk(d, r.disk(), { machine: x.machine });\n\t\t\tawait d.write(1 << 30, [new Uint8Array(4096).fill(1)]);", test: e2e("first"), says: /uses the golden machine/ },
	{ what: "the check does not look for JSPI", file: "app/src/checks.ts", from: "else if (!f.jspi) {", to: "else if (!f.jspi && f.hasDisk && !f.hasDisk) {", test: limits("edge"), says: /FAIL edge/ },
	{ what: "a second tab does not look at the lock", file: "app/src/claim.ts", from: "return Claim.#hold(name, { ifAvailable: true }", to: "return Claim.#hold(name, { mode: \"shared\" }", test: e2e("tabs"), says: /FAIL tabs/ },
	{ what: "the reader of a saved machine does not compare the hashes", file: "disk/src/pack.ts", from: "!checkRecord(c, io, r, this.seed) || ", to: "", test: ["files.ts", "bad"], says: /FAIL bad/ },
	{ what: "the service worker does not add the headers", file: "app/src/sw.ts", from: "headers.set(\"cross-origin-embedder-policy\", \"require-corp\");", to: "", test: limits("headers"), says: /adds the headers/ },
	{ what: "a machine that works is put to sleep", file: "mem/src/plan.ts", from: "const works = network || s.jobs === null || !!s.jobs?.length, long", to: "const works = false, long", test: unit("saver"), says: /✖ a machine with a job of the user goes on/ },
	{ what: "the disk loses one write in 97", file: "app/src/disks.ts", from: "class DataDisk extends SegDevice implements HostDisk {", to: "let writes = 0;\nclass DataDisk extends SegDevice implements HostDisk {\n\toverride write(off: number, views: Uint8Array[]) { if (++writes % 97 === 0) return; return super.write(off, views); }", test: ["survive.ts", "tab", "6"], says: /FAIL survive/ },
	{ what: "a full drive is not reported", file: "app/src/menu.ts", from: "else if (r.type === \"space\") {", to: "else if (r.type === \"space\" && r.state === \"ok\") {", test: limits("full"), says: /almost full/ },
	{ what: "a new kernel is used at once, not at a clean restart", file: "app/src/session.ts", from: "\t\tthis.#emit(\"step\", \"kernel\");\n", to: "\t\tthis.#emit(\"step\", \"kernel\");\n\t\tawait this.#renew();\n", test: limits("update"), says: /has its old kernel/ },
	{ what: "the old kernel is forgotten before the new one is proven", file: "app/src/machines.ts", from: "previous: r.previous ?? r.release, release", to: "previous: null, release", test: unit("machines"), says: /not ok|✖/ },
	{ what: "kept content is removed by the role of a part", file: "app/src/content.ts", from: "if (d && needed.has(d)) continue;", to: "if (d && needed.has(d) && !k.url.endsWith(\"a.wasm\")) continue;", test: unit("content"), says: /not ok|✖/ },
	{ what: "wrong bytes of the site are kept", file: "app/src/content.ts", from: "await partDigest(files) !== p.digest", to: "await partDigest(files) === \"\"", test: unit("content"), says: /not ok|✖/ },
	{ what: "a pack holds up the start", file: "app/src/session.ts", from: "void (now ?? packs()).then(", to: "await (now ?? packs()).then(", test: unit("session"), says: /not ok|✖/ },
	{ what: "a pack of another kernel is used", file: "app/src/machine-options.ts", from: ".filter((x) => x.abi === p.packAbi)", to: "", test: unit("session"), says: /not ok|✖/ },
	{ what: "a machine that was never ready is shown", file: "app/src/machines.ts", from: "ready: all.filter((r) => r.state === \"ready\")", to: "ready: all", test: unit("machines"), says: /not ok|✖/ },
	{ what: "a new release brings its guest program to an old image", file: "app/src/release.ts", from: "\t\t...o, kernel: n.kernel,", to: "\t\t...o, agent: n.agent, kernel: n.kernel,", test: unit("release"), says: /not ok|✖/ },
	{ what: "a guest that is not ready is saved", file: "app/src/session.ts", from: "await this.#ops.suspend();", to: "await this.#ops.suspend().catch(() => {});", test: unit("saver"), says: /✖ a guest that is not ready for a save/ },
	{ what: "a tab gives the machine away although it cannot save it", file: "app/src/session.ts", from: "if (this.machine && this.state === \"running\" && !lose) {", to: "if (this.state === \"off\") {", test: unit("saver"), says: /✖ a machine that cannot be saved/ },
	{ what: "a tab takes the machine by force after a refusal", file: "app/src/claim.ts", from: "if (!lose || !(await holds(`turn ${name}`))) throw kept;", to: "", test: unit("claim"), says: /✖ a tab that cannot save/ },
	{ what: "a deletion does not look who has the machine now", file: "app/src/claim.ts", from: "if (!l || !(await holds(name))) return false;", to: "if (!l) return false;", test: unit("claim"), says: /✖ a tab that stood still while another one/ },
	{ what: "a deletion does not look for other tabs", file: "app/src/claim.ts", from: "navigator.locks.request(filesOf(name), { ifAvailable: true }", to: "navigator.locks.request(filesOf(name), { mode: \"shared\" }", test: unit("claim"), says: /✖ a tab that stood still/ },
	{ what: "an ended session writes its record", file: "app/src/record.ts", from: "if (this.#over) throw", to: "if (!this.now) throw", test: unit("session"), says: /✖ a new release that waited/ },
	{ what: "an erased machine comes back with a late write", file: "app/src/machines.ts", from: "this.#dir(id, create)", to: "this.#dir(id, true)", test: unit("machines"), says: /✖ nothing writes/ },
	{ what: "a tab that lost its machine still writes the record", file: "app/src/machines.ts", from: "if (!(await this.#mine(id))) throw", to: "if (!id) throw", test: unit("machines"), says: /✖ a tab that lost its machine/ },
	{ what: "the removal of cut work needs space", file: "app/src/machines.ts", from: "if (now?.state !== \"ready\" && !now?.setup) return;", to: "if (!now) return;", test: unit("machines"), says: /✖ a full drive/ },
	{ what: "a guest that ended blocks all later operations", file: "app/src/session.ts", from: "Promise.race([fn(), this.#closed.promise])", to: "fn()", test: unit("saver"), says: /✖ a guest that ends in the middle/ },
	{ what: "the way back to a release that is gone", file: "app/src/session.ts", from: "\t\t\tif (old) {", to: "\t\t\tif (old || !old) {", test: unit("session"), says: /✖ a new release that fails|✖ .*session\.test/ },
	{ what: "wrong bytes of a piece go on to the machine", file: "mem/src/image-source.ts", from: "if (h[i] !== hashes[c * CHUNK_HASH + i]) return false;", to: "", test: unit("parts"), says: /not ok|✖/ },
	{ what: "a kernel with wrong bytes is used", file: "app/src/content.ts", from: "await digestOf(bytes) !== p.digest", to: "await digestOf(bytes) === \"\"", test: unit("content"), says: /✖ a kernel with wrong bytes/ },
	{ what: "the rest of the image waits for a guest that stands still", file: "mem/src/vm.ts", from: "() => this.frozen || this.#busy < 0.5", to: "() => this.#busy < 0.5", test: e2e("park"), says: /FAIL park.*all of the image/ },
	{ what: "a page with an unsaved machine goes without a question", file: "app/src/leaving.ts", from: "if (!s.saveNow(BEFORE_MS) && s.unsaved && !s.machine?.written) e.preventDefault();", to: "s.saveNow(BEFORE_MS);", test: e2e("resume"), says: /FAIL resume/ },
	{ what: "after a deletion the page loads the address of the machine that is gone", file: "app/src/menu.ts", from: "location.assign(app.page);", to: "location.reload();", test: ["files.ts", "open"], says: /FAIL open/ },
	{ what: "the text for a page that does not open comes at once", file: "design/css/machine.css", from: "late 0s 10s", to: "late 0s 1s", test: ["updates.ts", "missing"], says: /FAIL missing/ },
	{ what: "a new worker begins while the page ends", file: "app/src/saver.ts", from: "if (m.ending) throw new CodedError(\"save-cancelled\", \"the page ends\");", to: "", test: unit("saver-input"), says: /✖ while the page ends/ },
	{ what: "a save after which Linux goes on ends the hurry of the first one", file: "mem/src/plan.ts", from: "this.#stood ||= step === \"park\";", to: "this.#stood = true;", test: unit("saver"), says: /✖ the network of a start moves/ },
	{ what: "the session thinks that a machine with new input is saved", file: "app/src/saver.ts", from: "return this.#input !== this.#savedInput;", to: "return false;", test: unit("saver-input"), says: /✖ a save only covers/ },
	{ what: "a new worker does not wait for the end of the page", file: "mem/src/machine.ts", from: "while (this.#end) await this.#end.over.promise;", to: "", test: e2e("leave"), says: /FAIL leave.*between two workers/ },
	{ what: "the saved memory of a Linux that turned off stays", file: "app/src/session.ts", from: "if (clean) await this.o.machines.dropMemory(this.record.id)", to: "if (clean) await Promise.resolve()", test: unit("session"), says: /✖ a restart of the page starts again/ },
	{ what: "a record that another tab writes now is not there", file: "app/src/machines.ts", from: "if (tries > 20 || !missing(e) &&", to: "if (missing(e)) return null; if (tries > 0 || !missing(e) &&", test: e2e("tabs"), says: /FAIL tabs.*is written now is there/ },
	{ what: "a page that ends while the machine wakes does not save it", file: "app/src/session.ts", from: "!(this.#fresh && this.state === \"starting\")", to: "this.state !== \"starting\"", test: unit("session"), says: /✖ a page that ends while/ },
	{ what: "the page says saved although a command still waits", file: "mem/src/machine.ts", from: "const all = !this.#input.length;", to: "const all = true;", test: e2e("leave"), says: /FAIL leave.*between two workers/ },
	{ what: "a file without the newest changes is called complete", file: "app/src/session.ts", from: "await m.sync().catch(", to: "await m.sync().then(() => true).catch(", test: unit("session"), says: /✖ a file of a machine whose newest/ },
	{ what: "a slow PC compiles the kernel again at each visit", file: "app/src/content.ts", from: "const CACHE_MS = 1000;", to: "const CACHE_MS = 150;", test: unit("content"), says: /✖ a slow PC gets the kernel/ },
	{ what: "the start reads the kept files only to compare them", file: "app/src/content.ts", from: "compare ? this.sound(p) : this.has(p)", to: "this.sound(p)", test: unit("content"), says: /✖ the start reads no kept file/ },
	{ what: "keys before Linux goes on are for nobody", file: "app/src/keys-early.ts", from: "isComposing || !nobody()", to: "isComposing || nobody()", test: ["typing.ts", "early"], says: /FAIL early/ },
	{ what: "Ctrl+C goes to Linux while text is marked on the page", file: "app/src/keys-early.ts", from: "return !!getSelection()?.toString();", to: "return false;", test: ["typing.ts", "marked"], says: /FAIL marked/ },
	{ what: "the keys do not wait at a start in a tab where a Linux ran before", file: "app/src/main.ts", from: "\t\tthis.typed.hold();\n", to: "", test: ["typing.ts", "boot"], says: /FAIL boot/ },
	{ what: "a click into the terminal writes the clipboard", file: "app/src/terminal.ts", from: "\t\tt.open(box);\n", to: "\t\tt.open(box);\n\t\tbox.addEventListener(\"mouseup\", () => void navigator.clipboard.writeText(t.getSelection()));\n", test: ["typing.ts", "clipboard"], says: /the first click/ },
	{ what: "Ctrl+C does nothing after a double click on an empty place", file: "app/src/terminal.ts", from: "e.shiftKey || this.term.getSelection()", to: "e.shiftKey || this.term.hasSelection()", test: ["typing.ts", "clipboard"], says: /FAIL clipboard/ },
	{ what: "the status line speaks before the page has looked", file: "app/src/offline.ts", from: "missing: this.#looked && !(this.#image.ready && parts)", to: "missing: !(this.#image.ready && parts)", test: ["typing.ts", "rest"], says: /FAIL rest/ },
];

const here = import.meta.dirname, repo = join(here, "../.."), work = need("WORK"), root = join(need("TEST_WORK"), "plant");
if (process.argv[2] === "--list") {
	for (const [i, f] of FAULTS.entries()) console.log(`${i + 1}. ${f.what}: ${f.test.join(" ")}${readFileSync(join(repo, f.file), "utf8").split(f.from).length === 2 ? "" : ` (NO LONGER FITS ${f.file})`}`);
	process.exit(0);
}
const want = process.argv.slice(2).map(Number);
let bad = 0;
for (const [i, f] of FAULTS.entries()) {
	if (want.length && !want.includes(i + 1)) continue;
	rmSync(root, { recursive: true, force: true });
	mkdirSync(join(root, "work"), { recursive: true });
	for (const part of ["app", "design", "desktop", "disk", "mem", "net", "sdk"]) cpSync(join(repo, part), join(root, part), { recursive: true, filter: (p) => !/\/(node_modules|\.work|dist)$/.test(p) });
	// The build looks up there where its inputs were made.
	cpSync(join(repo, "inputs.lock.json"), join(root, "inputs.lock.json"));
	symlinkSync(need("NODE_PATH_DIR"), join(root, "node_modules"));
	for (const n of ["sdk", "codec.wasm", "golden"]) symlinkSync(join(work, n), join(root, "work", n));
	const file = join(root, f.file), text = readFileSync(file, "utf8");
	if (text.split(f.from).length !== 2) {
		bad++;
		console.log(`NOT TRIED ${i + 1}. ${f.what}: its text is not once in ${f.file}, so this fault needs a new one`);
		continue;
	}
	writeFileSync(file, text.replace(f.from, () => f.to));
	const env = { ...process.env, WORK: join(root, "work"), OUT: join(root, "site"), TEST_WORK: join(root, "test") };
	// A unit test needs no build.
	const alone = f.test[0]!.startsWith("unit/");
	for (const step of alone ? [] : ["page", "tests"]) {
		const b = spawnSync("sh", [join(root, "app/build.sh"), step], { env, encoding: "utf8" });
		if (b.status) throw new Error(`fault ${i + 1}: the build failed\n${b.stdout}${b.stderr}`);
	}
	const t = spawnSync(process.execPath, [...(alone ? ["--test", "--test-timeout=60000"] : []), join(root, "app/test", f.test[0]!), ...f.test.slice(1)], { env, encoding: "utf8", timeout: 900_000, maxBuffer: 1 << 28 });
	const found = t.status === 1 && f.says.test(t.stdout);
	if (!found) bad++;
	const why = t.stdout.split("\n").find((l) => l.startsWith("FAIL"))?.slice(0, 160) ?? `exit ${t.status}`;
	console.log(`${found ? "found" : "NOT FOUND"} ${i + 1}. ${f.what}: ${f.test.join(" ")}: ${why}`);
}
rmSync(root, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

// SPDX-License-Identifier: 0BSD
// What a user of a system waits for, and what it costs: from the click to the
// first answered command, with no limit and on a line of 20 Mbit/s and 40 ms;
// a later visit; the memory of the guest at the prompt.
//
//   node app/test/visits.ts [ROUNDS]      OUT: the site of one system
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { forGolden, setupGolden } from "../systems/golden-choice.ts";
import { withSelection } from "../systems/layers.ts";
import type { Release } from "../src/release.ts";
import { drop } from "../../mem/test/leftovers.ts";
import { until } from "./setup-steps.ts";
import { Chrome, profile, sleep, Tab, TestSite } from "./site.ts";

/** The prompt of any shell. */
const PROMPT = /[$#%] ?$/;
const rounds = Number(process.argv[2] ?? 3), median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]!;
const LINES = { "no limit": {}, "20 Mbit/s, 40 ms": { rate: 20e6 / 8, rtt: 40 } };

let commandNumber = 0;
/** Each answer has a new number. A saved terminal can still show the previous answer. */
async function answer(t: Tab, from: number): Promise<number> {
	await t.waitText(PROMPT, 240_000);
	const tag = `r-${++commandNumber}`;
	await t.type(`echo ${tag}-$((40 + 2)) $(id -un)`);
	await t.waitText(new RegExp(`${tag}-42 user`), 60_000);
	return Date.now() - from;
}

/** Compare each static file that contributed bytes before the shell answered. */
async function compareTransfers(base: string, expected: ReadonlyMap<string, number>, site: string, sent: ReadonlyMap<string, number>) {
	const digest = async (file: string) => {
		const hash = createHash("sha256");
		for await (const bytes of createReadStream(file)) hash.update(bytes);
		return hash.digest("hex");
	};
	for (const path of new Set([...expected.keys(), ...sent.keys()])) {
		assert.equal(sent.get(path), expected.get(path), `bytes sent for ${path}`);
		const file = path === "/" ? "index.html" : path;
		assert.equal(await digest(join(site, file)), await digest(join(base, file)), `contents of ${path}`);
	}
}

/** A retry of one piece cannot stand in for a missing piece. */
function checkWholeTransfer(site: TestSite, release: Release, digest: string): void {
	const part = release.parts[digest]!, piece = part.piece ?? part.bytes;
	for (const [i, file] of part.files.entries()) {
		const expected = Math.min(piece, part.bytes - i * piece);
		assert.ok((site.sent.get(`/c/${digest}/${file}`) ?? 0) >= expected, `incomplete ${part.role} piece ${file}`);
	}
}

/** A fresh plain machine must never request a selection disk or its golden. */
function checkPlainRequests(site: TestSite): void {
	const release = site.release, p = release.systems[release.system]!;
	assert.ok(!p.layers?.length, "the plain system has no attached layers");
	for (const [digest, part] of Object.entries(release.parts)) {
		if (part.role === "layer" || part.role === "golden" && digest !== p.golden) {
			assert.ok(!site.asked.some(path => path.startsWith(`/c/${digest}/`)), `plain machine requested ${part.role} ${digest}`);
		}
	}
}

/** Compare two builds with the same disk and a fresh browser profile for each visit. */
async function plain(out: string, installer: boolean) {
	process.env.OUT = out;
	const s = await new TestSite({ brotli: true }).start(), dir = profile("plain");
	let browser: Chrome | null = null;
	try {
		browser = await Chrome.launch(dir);
		let t = await Tab.open(browser, s, installer ? undefined : "globalThis.bunixTest = { session: { background: false } }");
		let start: number;
		if (installer) {
			({ start } = await installSetup(t, s, dir, []));
			assert.deepEqual(await t.p.evaluate("bunix.record.features ?? []"), []);
		} else {
			await t.waitView("setup");
			start = Date.now();
			await t.p.evaluate("void bunix.first()");
			await t.waitRunning();
		}
		const first = await answer(t, start), imageBytes = s.sentOf(s.main.image), bytes = s.bytes;
		const sent = new Map(s.sent);
		checkPlainRequests(s);
		const guest = await t.must("printf 'visit check' >/home/user/visit-check; sync; sha256sum /home/user/visit-check");
		await t.p.evaluate("bunix.session.sleep()");
		const files = await t.p.evaluate(`(async () => {
			const root = await (await navigator.storageBuckets.open("web-disk")).getDirectory();
			const paths = [];
			const walk = async (dir, prefix) => {
				for await (const entry of dir.values()) {
					const path = prefix + entry.name.replace(/[0-9a-f]{32,64}/g, "ID");
					if (entry.kind === "directory") await walk(entry, path + "/");
					else paths.push(path);
				}
			};
			await walk(root, "");
			return paths.sort();
		})()`) as string[];
		await browser.close();
		browser = await Chrome.launch(dir);
		const next = Date.now();
		t = await Tab.open(browser, s);
		const { how } = await t.waitRunning(), later = await answer(t, next);
		assert.equal(how, "resumed");
		assert.equal(await t.must("sha256sum /home/user/visit-check"), guest);
		return { first, later, bytes, imageBytes, files, guest, sent };
	} finally {
		await browser?.close();
		await s.stop();
		drop(dir);
	}
}

/** Time a fresh machine through its first shell answer. Include the complete layer transfer. */
async function firstGolden(desktop: boolean): Promise<number> {
	const site = new TestSite({ brotli: true }), system = site.release.system;
	const source = site.release, p = source.systems[system]!;
	const selection = desktop ? p.selections?.find((s) => s.features.length === 1 && s.features[0] === "desktop") : null;
	assert.ok(!desktop || selection, "publish a desktop-only selection");
	const selected = withSelection(source, system, selection ?? null);
	const copy = desktop ? setupGolden(selected, system, ["desktop"]) : null;
	if (desktop) assert.ok(copy, "missing compatible desktop golden");
	const release = copy ? forGolden(selected, system, copy.memory) : selected, plan = release.systems[system]!;
	assert.ok(plan.golden, `missing golden for ${desktop ? "desktop" : "plain"}`);
	const dir = profile("first-golden");
	await site.start();
	let browser: Chrome | undefined;
	try {
		browser = await Chrome.launch(dir);
		const tab = await Tab.open(browser, site, "globalThis.bunixTest = { session: { background: false } }");
		await tab.waitView("setup");
		await tab.p.evaluate((release: Release) => {
			(globalThis as unknown as { bunix: { newest: Release } }).bunix.newest = release;
		}, release);
		const start = Date.now();
		await tab.p.evaluate("void bunix.first()");
		const report = await tab.waitRunning(300_000);
		const ms = await answer(tab, start);
		const phases = await tab.p.evaluate(`(({ openMs, ms, load }) => ({
			openMs, vmMs: ms, memoryMs: load?.ms
		}))(bunix.session.machine.report)`);
		console.log(JSON.stringify({ machine: desktop ? "desktop" : "plain", answerMs: ms, readyMs: report.readyMs, phases }));
		assert.equal(report.how, "source", "the fresh machine must use its golden");
		assert.ok(site.sentOf(plan.golden) > 0, "the selected golden was transferred");
		for (const d of selection?.layers ?? []) checkWholeTransfer(site, source, d);
		if (desktop) await tab.must("test -s /var/lib/podos/web-menu && icewm --version");
		else checkPlainRequests(site);
		return ms;
	} finally {
		await browser?.close();
		await site.stop();
		drop(dir);
	}
}

/** The two recipes differ only in the requested features. Time starts at approval. */
async function installSetup(tab: Tab, site: TestSite, dir: string, features: string[]) {
	await tab.waitView("setup");
	const file = join(dir, "visit.bunix.json");
	writeFileSync(file, JSON.stringify({ bunix: 1, system: site.release.system, features }));
	const [picker] = await Promise.all([tab.p.waitForEvent("filechooser"), tab.p.click("#setup-file")]);
	await picker.setFiles(file);
	const atPage = (name: string) => `document.getElementById("setup").dataset.page === ${JSON.stringify(name)}`;
	await until(tab, "the setup file review", atPage("summary"), 10_000);
	if (features.includes("desktop")) await tab.p.evaluate(`{
		const begin = bunix.begin.bind(bunix);
		bunix.begin = (...args) => {
			const session = begin(...args);
			session.addEventListener("proven", () => { globalThis.firstSetupBoot ??= session.how; }, { once: true });
			return session;
		};
	}`);
	const start = Date.now();
	await tab.p.click("#setup-next");
	await until(tab, "the installed machine", atPage("ready"), 600_000);
	const installedMs = Date.now() - start;
	await tab.p.click("#setup button.main");
	await tab.waitRunning();
	return { start, installedMs };
}

/** Time the installer from approval of a setup file through the first interactive answer. */
async function firstSetup(desktop: boolean): Promise<number> {
	const site = await new TestSite({ brotli: true }).start(), dir = profile("first-setup");
	const features = desktop ? ["desktop"] : [];
	let browser: Chrome | undefined;
	try {
		browser = await Chrome.launch(dir);
		const tab = await Tab.open(browser, site);
		const { start, installedMs } = await installSetup(tab, site, dir, features);
		const ms = await answer(tab, start), bytes = site.bytes;
		assert.deepEqual(await tab.p.evaluate("bunix.record.features ?? []"), features);
		if (desktop) {
			const release = site.release;
			const choice = release.systems[release.system]!.selections?.find(s => s.features.length === 1 && s.features[0] === "desktop");
			assert.ok(choice?.golden, "publish a desktop-only golden");
			assert.equal(await tab.p.evaluate("globalThis.firstSetupBoot"), "source", "setup used the desktop golden");
			for (const d of [choice.golden, ...choice.layers]) checkWholeTransfer(site, release, d);
			await tab.must("test -s /var/lib/podos/web-menu && icewm --version");
		} else checkPlainRequests(site);
		console.log(JSON.stringify({ setup: desktop ? "desktop" : "plain", installedMs, answerMs: ms, bytes }));
		return ms;
	} finally {
		await browser?.close();
		await site.stop();
		drop(dir);
	}
}

/** A stale selection copy must cost the same page bytes as an absent copy. */
if (process.argv[2] === "--rejected-golden") {
	const work = resolve(process.env.WORK!), source = new TestSite(), p = source.main;
	const choice = p.selections?.[0];
	assert.ok(p.golden && choice, "build a plain golden and publish a selection first");
	const temp = mkdtempSync(join(work, "test-rejected-"));
	try {
		const out = join(temp, "site"), dir = join(temp, "golden", source.release.system);
		for (const file of ["sdk", "codec.wasm"]) symlinkSync(join(work, file), join(temp, file));
		mkdirSync(dir, { recursive: true });
		const env: NodeJS.ProcessEnv = { ...process.env, WORK: temp, OUT: out };
		if (p.desktop) env.DESKTOP ??= join(work, "desktop/part");
		const build = () => {
			execFileSync("sh", [join(import.meta.dirname, "../build.sh"), "page"], { stdio: "inherit", env });
			const pointer = JSON.parse(readFileSync(join(out, "site.json"), "utf8"));
			const r: Release = JSON.parse(readFileSync(join(out, "c", pointer.release, "release.json"), "utf8"));
			assert.ok(r.systems[r.system]!.selections?.length);
			assert.ok(r.systems[r.system]!.selections!.every(s => !s.golden));
			return pointer.build as string;
		};
		const expected = build();
		// The plain copy has a valid header and a disk. Its layer list is wrong.
		symlinkSync(join(work, "golden", source.release.system), join(dir, choice.features.join("+")), "dir");
		assert.equal(build(), expected, "a refused golden changed the published page");
		console.log("The build ID matches with the selection copy absent and refused.");
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
	process.exit(0);
}

if (process.argv[2] === "--desktop-first" || process.argv[2] === "--setup-first") {
	const visit = process.argv[2] === "--setup-first" ? firstSetup : firstGolden;
	const count = Number(process.argv[3] ?? 5), differences: number[] = [];
	assert.ok(Number.isSafeInteger(count) && count >= 1 && count % 2 === 1, "use an odd number of pairs");
	for (let i = 0; i < count; i++) {
		const firstIsDesktop = i % 2 === 1;
		const a = await visit(firstIsDesktop), b = await visit(!firstIsDesktop);
		const [plain, desktop] = firstIsDesktop ? [b, a] : [a, b];
		differences.push(desktop - plain);
		console.log(JSON.stringify({ plain, desktop, differenceMs: desktop - plain }));
	}
	const difference = median(differences);
	console.log(`Median paired desktop delay: ${difference} ms`);
	assert.ok(difference <= 1000, "the desktop first start took more than one extra second");
	process.exit(0);
}

if (["--compare", "--plain-bytes", "--setup-plain-bytes"].includes(process.argv[2] ?? "")) {
	const old = process.argv[3], now = process.env.OUT, rounds = Number(process.argv[4] ?? 3);
	if (!old || !now || !Number.isSafeInteger(rounds) || rounds < 1) throw new Error("use OUT and --compare BASELINE ROUNDS");
	for (let i = 0; i < rounds; i++) {
		const pair = [];
		for (const site of i % 2 ? [now, old] : [old, now]) pair.push(await plain(site, process.argv[2] === "--setup-plain-bytes"));
		if (i % 2) pair.reverse();
		const [base, current] = pair as [Awaited<ReturnType<typeof plain>>, Awaited<ReturnType<typeof plain>>];
		for (const [name, { files, guest, sent, ...metrics }] of [["base", base], ["current", current]] as const)
			console.log(name, JSON.stringify({ ...metrics, files: files.length }));
		if (process.argv[2] !== "--compare") {
			assert.equal(current.imageBytes, base.imageBytes, "base image transfer to the first shell answer");
			await compareTransfers(old, base.sent, now, current.sent);
			assert.equal(current.bytes, base.bytes, "total transfer to the first shell answer");
		}
		assert.deepEqual(current.files, base.files, "the file names in the storage bucket after a save");
		assert.equal(current.guest, base.guest, "the saved guest file");
	}
	process.exit(0);
}

for (const [name, line] of Object.entries(LINES)) {
	const first: number[] = [], bytes: number[] = [], later: number[] = [], how = new Set<string>();
	let memory = "";
	for (let i = 0; i < rounds; i++) {
		const s = await new TestSite({ ...line, brotli: true }).start(), dir = profile("visits");
		let b = await Chrome.launch(dir);
		try {
			let t = await Tab.open(b, s, `globalThis.bunixTest = { session: { background: false } }`);
			await t.waitView("setup", 120_000);
			let t0 = Date.now();
			await t.p.evaluate("void bunix.first()");
			await t.waitRunning(300_000);
			first.push(await answer(t, t0));
			bytes.push(s.bytes);
			how.add(`first ${(await t.report()).how}`);
			memory = await t.must("free -m | awk '/^Mem/ { print $3 \" of \" $2 \" MiB used, \" $6 \" MiB cache\" }'");
			// The machine is saved by itself when nobody types.
			await sleep(12_000);
			await b.close();
			b = await Chrome.launch(dir);
			t0 = Date.now();
			t = await Tab.open(b, s);
			await t.waitRunning(300_000);
			later.push(await answer(t, t0));
			how.add(`later ${(await t.report()).how}`);
		} finally {
			await b.close();
			await s.stop();
			drop(dir);
		}
	}
	console.log(`${name}: click to the first answer ${(median(first) / 1000).toFixed(1)} s (${first.map((x) => (x / 1000).toFixed(1)).join(" ")}), ${(median(bytes) / 1e6).toFixed(1)} MB; later visit ${(median(later) / 1000).toFixed(1)} s (${later.map((x) => (x / 1000).toFixed(1)).join(" ")}); ${memory}; ${[...how].join(", ")}`);
}
process.exit(0);

// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { judge, type Facts } from "../../app/src/checks.ts";
import { faultGuide, noticeGuide, welcomeGuide } from "../../app/src/help.ts";
import { sceneRequests } from "../site/test/scene-requests.ts";
import { checkIds, words } from "../../app/src/words.ts";

const root = resolve(import.meta.dirname, "../..");
const out = mkdtempSync(join(tmpdir(), "bunix-site-"));
const read = (path: string) => readFileSync(join(out, path), "utf8");

before(() => {
	for (const name of ["tokens", "base", "setup", "machine"]) {
		copyFileSync(join(root, `design/css/${name}.css`), join(out, `${name}.css`));
	}
	for (const name of ["familjen", "atkinson"]) {
		copyFileSync(join(root, `design/fonts/${name}.woff2`), join(out, `${name}.woff2`));
	}
	for (const file of readdirSync(join(root, "design/site/pictures"))) {
		copyFileSync(join(root, "design/site/pictures", file), join(out, file));
	}
	copyFileSync(join(root, "design/site/icon.svg"), join(out, "icon.svg"));
	execFileSync(process.execPath, [join(root, "design/site/site.ts"), out]);
});
after(() => rmSync(out, { recursive: true, force: true }));

test("the published search script leaves examples and fault articles in their own files", () => {
	const js = buildSync({
		entryPoints: [join(root, "design/site/search.ts")], bundle: true,
		format: "esm", target: "chrome137", minify: true, write: false,
	}).outputFiles[0]!.text;
	for (const text of ["These are example computers", "The drive is full", "The log of a Linux"]) {
		assert.ok(!js.includes(text), `unrelated text in search: ${text}`);
	}
});

test("the help directory opens the developer guides at their published addresses", () => {
	assert.ok(read("help/index.html").includes('href="/help/developers/"'));
	for (const guide of ["how", "build", "host", "report", "contribute"]) {
		assert.ok(read("help/developers/index.html").includes(`href="/help/developers/${guide}/"`));
		assert.match(read(`help/developers/${guide}/index.html`), /<h1\b/);
	}
});

test("the header marks Help as the current page only on the help directory", () => {
	const head = (path: string) => read(path).split('<header class="site-head">')[1]!.split("</header>")[0]!;
	assert.match(head("help/index.html"), /<a href="\/help\/" aria-current="page">Help<\/a>/);
	assert.doesNotMatch(head("help/keyboard/index.html"), /aria-current="page"/);
});

test("help uses the same mark as the Linux page", () => {
	const page = readFileSync(join(root, "app/page/index.html"), "utf8");
	const mark = page.match(/<svg class="brand"[\s\S]*?<\/svg>/)?.[0];
	assert.ok(mark);
	assert.ok(read("help/index.html").includes(mark));
});

test("every runtime message and startup check has a fault page with a file answer first", () => {
	const checks = readFileSync(join(root, "app/src/checks.ts"), "utf8");
	const ids = new Set([...Object.keys(words.codes), ...checkIds, "unknown"]);
	for (const match of checks.matchAll(/\b(?:warn|stop)\("([^"]+)"/g)) ids.add(match[1]!);
	const directory = read("help/faults/index.html");
	for (const id of ids) {
		assert.equal(faultGuide(id), `faults/${id}`, id);
		assert.ok(directory.includes(`href="/help/faults/${id}/"`), id);
		const page = read(`help/faults/${id}/index.html`);
		const article = page.match(/<article\b[^>]*>([\s\S]*?)<\/article>/)?.[1];
		assert.ok(article, id);
		assert.equal(article.match(/<h1\b/g)?.length, 1, id);
		assert.equal(article.match(/<h2\b[^>]*>([^<]*)<\/h2>/)?.[1], "Is anything lost?", id);
		const answer = article.match(/Is anything lost\?<\/h2><p>(.*?)<\/p>/s)?.[1] ?? "";
		assert.match(answer, /^(?:Yes|No|Not yet|We cannot tell)\. \S/, `${id} needs a direct answer about the reader’s files`);
		if (id === "disk-none") assert.match(answer, /^Yes\./);
		if (id === "content-offline" || id === "secure") assert.match(answer, /^No\./);
		if (id === "guest-silent" || id === "disk-damaged") assert.match(answer, /^We cannot tell\./);
	}
});

test("an unfinished browser check links to a retry without diagnosing a full drive or a slow PC", () => {
	const facts: Facts = {
		browser: { name: "Edge", version: 161, chromium: true, desktop: true },
		secure: true, isolated: true, basics: true, jspi: true, files: "NoWorker",
		free: 0, hasDisk: false, host: "example.org", speed: 0,
	};
	const problems = judge(facts);
	assert.deepEqual(problems.map(p => [p.id, p.stops]), [["browser-check", true]]);
	assert.match(problems[0]!.steps.join(" "), /Try again/);
	assert.match(read(`help/${faultGuide(problems[0]!.id)}/index.html`), /The browser check did not finish/);
	const [speed] = judge({ ...facts, files: null, free: null });
	assert.equal(speed?.stops, false);
	assert.match(speed!.text, /could not measure/);
});

test("the first sentence of a guide comes before its picture and section links", () => {
	for (const slug of ["first-steps", "text-only", "saving", "setup-file"]) {
		const article = read(`help/${slug}/index.html`).split('<article class="prose">')[1]!.split("</article>")[0]!;
		assert.match(article, /<\/h1>\s*<p>/, slug);
	}
});

test("welcome help checks the programs offered together on each system", () => {
	const desktop = { desktop: {} };
	assert.equal(welcomeGuide([{ ...desktop, features: { desktop: {}, browser: {} } }])[2], "first-steps");
	assert.equal(welcomeGuide([{ ...desktop, features: { desktop: {} } }, { ...desktop, features: { browser: {} } }])[2], "programs");
	assert.equal(welcomeGuide([{ features: { desktop: {}, browser: {} } }])[2], "text-only",
		"the guide needs a desktop component that can display the program");
	assert.equal(welcomeGuide([{}])[2], "text-only");
});

test("only guides with four or more sections have a local contents list", () => {
	for (const slug of ["first-steps", "text-only", "keyboard", "saving", "questions"]) {
		const article = read(`help/${slug}/index.html`).split('<article class="prose">')[1]!.split("</article>")[0]!;
		const sections = article.match(/<h2\b/g)?.length ?? 0;
		assert.equal(article.includes('aria-label="On this page"'), sections >= 4, slug);
		if (sections >= 4) assert.match(article, /<summary>On this page<\/summary>/, slug);
	}
});

test("both Firefox links show the desktop with the browser dock in both themes", () => {
	const start = read("help/index.html").split('href="/help/first-steps/"')[1]!.split("</a>")[0]!;
	const guide = read("help/first-steps/index.html").split("<article")[1]!.split("</article>")[0]!;
	for (const page of [start, guide]) {
		assert.ok(page.includes('srcset="/firefox-dark.webp"'));
		assert.ok(page.includes('src="/firefox-light.webp"'));
	}
});

test("published Firefox instructions name the choices in the actual release", () => {
	const dir = mkdtempSync(join(tmpdir(), "bunix-release-guides-"));
	try {
		for (const name of ["app.css", "help-search.js"]) writeFileSync(join(dir, name), "");
		for (const [desktop, browser] of [[false, false], [true, false], [true, true]]) {
			const release = {
				format: 1, system: "debian", systems: {
					debian: { title: "Debian", version: "13.8", desktop: desktop ? { memoryMiB: 1024 } : null,
						features: { ...(desktop && { desktop: {} }), ...(browser && { browser: {} }) } },
				},
			};
			execFileSync(process.execPath, [join(root, "design/site/site.ts"), dir, "--publish", "--release"], { input: JSON.stringify(release) });
			const { pages } = JSON.parse(readFileSync(join(dir, "help-pages.json"), "utf8"));
			const manifest = JSON.parse(readFileSync(join(dir, "manifest.webmanifest"), "utf8"));
			assert.ok(manifest.screenshots.some((s: {src:string}) => s.src.endsWith("debian-terminal-light.webp")), "show the Debian terminal offered here");
			assert.equal(manifest.screenshots.some((s: {src:string}) => s.src.endsWith("firefox-light.webp")), browser, "show Firefox in the install dialog only where it can run");
			const intro = pages["help/first-steps/"].match(/<article class="prose">[\s\S]*?<\/h1>\s*<p>([\s\S]*?)<\/p>/)?.[1];
			assert.ok(intro);
			if (browser) {
				assert.match(intro, /If it lists a desktop and a web browser, choose “Install the recommended Linux”/);
				assert.doesNotMatch(intro, /does not offer Firefox/);
			} else {
				assert.match(intro, /Debian 13\.8/);
				assert.match(intro, desktop ? /desktop setup does not offer Firefox/ : /with a terminal/);
				assert.match(intro, /href="[^"]*help\/text-only\/"/);
				assert.doesNotMatch(intro, /Choose my own setup/);
				assert.match(pages["help/programs/"], /Check whether this setup offers Firefox/);
				assert.doesNotMatch(pages["help/first-steps/"], /Choose the desktop and browser during setup/);
			}
		}
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the illustrated terminal guides follow the default system", () => {
	const dir = mkdtempSync(join(tmpdir(), "bunix-terminal-guides-"));
	try {
		for (const name of ["app.css", "help-search.js"]) writeFileSync(join(dir, name), "");
		for (const [id, name, image] of [
			["debian", "Debian", "debian-prompt-light.webp"],
			["ubuntu", "Ubuntu", "ubuntu-terminal-light.webp"],
			["arch", "Arch Linux", "arch-terminal-light.webp"],
			["alpine", "Alpine Linux", "alpine-light.webp"],
			["other", "Alpine Linux", "alpine-light.webp"],
		] as const) {
			const release = { system: id, systems: { [id]: { title: id } } };
			execFileSync(process.execPath, [join(root, "design/site/site.ts"), dir, "--publish", "--release"], { input: JSON.stringify(release) });
			const { pages } = JSON.parse(readFileSync(join(dir, "help-pages.json"), "utf8"));
			for (const route of ["help/", "help/text-only/"]) {
				assert.ok(pages[route].includes(`%BASE%${image}"`), `${route} on ${id}`);
			}
			assert.ok(pages["help/text-only/"].includes(`a terminal running ${name}.`));
			assert.ok(readFileSync(join(dir, image)).length > 0);
		}
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the Firefox guide points to the menu in the pictured dock", () => {
	const page = read("help/first-steps/index.html");
	assert.doesNotMatch(page, /lower left/i);
	assert.match(page, /dock/i);
});

for (const id of ["disk-in-use", "device-busy", "secure"]) {
	test(`a missing fault explanation stops the builder (${id})`, () => {
		const dir = mkdtempSync(join(tmpdir(), "bunix-missing-guide-"));
		try {
			const source = join(dir, "design/site"), dest = join(dir, "out");
			cpSync(join(root, "design/site"), source, { recursive: true });
			symlinkSync(join(root, "app"), join(dir, "app"), "junction");
			mkdirSync(dest);
			for (const file of readdirSync(out)) {
				if (/\.(?:css|woff2|webp|svg)$/.test(file)) copyFileSync(join(out, file), join(dest, file));
			}
			const path = join(source, "words.ts"), text = readFileSync(path, "utf8");
			const lines = text.split("\n").filter(line => !line.trimStart().startsWith(`"${id}":`) && !line.trimStart().startsWith(`${id}: [`));
			assert.equal(lines.length, text.split("\n").length - 1);
			writeFileSync(path, lines.join("\n"));
			assert.throws(() => execFileSync(process.execPath, [join(source, "site.ts"), dest], { stdio: "pipe" }),
				(error: Error) => error.message.includes(id));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
}

test("the first guide opens setup on the site where the reader keeps Linux", () => {
	const page = read("help/first-steps/index.html");
	assert.ok(!page.includes('href="https://bunix.ajam.dev/"'));
	assert.match(page, /<article\b[^>]*>[\s\S]*?<a href="\/">[^<]+<\/a>/);
});

test("setup and the machine bar each have a keyboard path to contextual help", () => {
	const page = readFileSync(join(root, "app/page/index.html"), "utf8");
	for (const id of ["help-top", "help-machine", "page-help", "page-help-title"]) assert.ok(page.includes(`id="${id}"`), id);
});

test("the release script labels the shipped page", () => {
	const release = join(out, "label-test");
	mkdirSync(release);
	const page = join(release, "index.html"), worker = join(release, "sw.js");
	const hash = () => createHash("sha256").update(readFileSync(page)).digest("hex");
	copyFileSync(join(root, "app/page/index.html"), page);
	writeFileSync(worker, JSON.stringify({ "./": hash() }));
	execFileSync(process.execPath, [join(root, "scripts/label-testing.mjs"), page]);
	assert.match(readFileSync(page, "utf8"), /<p id="testing">[\s\S]*?<\/p>\s*<header id="top">/);
	assert.equal(JSON.parse(readFileSync(worker, "utf8"))["./"], hash());
});

test("the computer guides use the actions on the product home", () => {
	for (const id of ["computers", "remove"]) {
		const html = read(`help/${id}/index.html`);
		assert.ok(!html.includes("“Actions”"), `${id} refers to the example menu`);
	}
	assert.ok(read("help/computers/index.html").includes("“Your Linux computers”"));
	assert.ok(read("help/remove/index.html").includes("“Delete and start over”"));
});

test("the program guide directs Firefox users to setup and explains the controls for other programs", () => {
	const html = read("help/programs/index.html");
	assert.match(html, /<a href="\/help\/first-steps\/">Check whether this setup offers Firefox<\/a>/);
	for (const label of ["More", "Add or remove programs", "Apply", "Back to Linux"]) {
		assert.ok(html.includes(`“${label}”`), label);
	}
});

test("missing program files link to the choices for keeping changes", () => {
	const page = readFileSync(join(root, "app/page/index.html"), "utf8");
	for (const id of ["without", "d-without"]) {
		const element = page.split('id="' + id + '"')[1]!.split(id === "without" ? "</div>" : "</dialog>")[0]!;
		assert.match(element, /href="help\/faults\/layer-missing\/"/);
	}
	const guide = read("help/faults/layer-missing/index.html");
	for (const text of ["Start without saving", "Start with everything", "home folder", "unsaved work"]) assert.ok(guide.includes(text));
});

test("a failed system download explains the effect on files already saved in Linux", () => {
	for (const code of ["content-offline", "content-missing", "content-damaged"]) {
		const article = read(`help/faults/${code}/index.html`);
		const loss = article.match(/Is anything lost\?<\/h2><p>(.*?)<\/p>/s)?.[1];
		assert.ok(loss, code);
		assert.match(loss, /saved files|files (?:already )?(?:saved|on your Linux disk)|saved documents/i, code);
	}
});

test("the full-drive instructions protect writes still waiting in the running tab", () => {
	const page = read("help/faults/disk-full/index.html");
	assert.match(page, /keep (?:this|the|that) tab open/i);
	assert.match(page, /Try again/);
	assert.doesNotMatch(words.stalled, /haven't lost anything/i);
	assert.doesNotMatch(read("help/faults/low/index.html"), /still has room to save/i);
});

test("the full-drive guide covers a program whose save already failed", () => {
	const page = read(`help/${noticeGuide("space")}/index.html`);
	const steps = page.match(/What to do now<\/h2>\s*<ol>(.*?)<\/ol>/s)?.[1];
	assert.ok(steps);
	const items = [...steps.matchAll(/<li>(.*?)<\/li>/gs)].map(match => match[1]!);
	const failed = items.find(step => /no space left/i.test(step));
	assert.ok(failed, "cover the drive-full message shown when Linux has already returned a write error");
	assert.match(failed, /save .*again/i, "tell the reader to retry the save inside the program");
	assert.ok(items.some(step => /try again/i.test(step)), "keep the action for a write that is still waiting");
});

test("the space check explains what happens to an existing Linux disk", () => {
	const page = read("help/faults/space/index.html");
	assert.doesNotMatch(page, /The new disk has not been set up/);
	assert.match(page, /existing (?:Linux )?(?:disk|computer)|already have a Linux/i);
	assert.match(page, /site’s data/);
});

test("the memory and desktop guides use the button names on the Linux page", () => {
	const app = readFileSync(join(root, "app/page/index.html"), "utf8");
	for (const [slug, label] of [["speed", "Change memory limit"], ["first-steps", "Start desktop"]]) {
		assert.ok(app.includes(`>${label}</button>`), label);
		assert.ok(read(`help/${slug}/index.html`).includes(`“${label}”`), `${slug}: ${label}`);
	}
	const limits = read("help/speed/index.html");
	assert.match(limits, /drive on the PC fills up/i);
	assert.match(limits, /keep the tab open/i);
});

test("storage notices open the guide for the action that needs attention", () => {
	for (const [id, guide] of Object.entries({
		base: "saving", copy: "saving", allow: "windows-files", "not-saved": "windows-files",
		"folder-work": "windows-files", limit: "speed", storage: "windows-files",
	})) {
		assert.equal(noticeGuide(id), guide, id);
		assert.ok(read(`help/${guide}/index.html`).includes("<h1"));
	}
});

test("the file guides give the transfer actions available on the public page", () => {
	const files = read("help/windows-files/index.html"), save = read("help/saving/index.html");
	assert.match(files, /Drag the file from File Explorer/);
	assert.match(save, /Open saved copy/);
	assert.doesNotMatch(files + save, /Folders and copies|Run it from the file/);
});

test("the small-copy instructions explain what the other PC needs in everyday words", () => {
	const guide = read("help/saving/index.html").split('<article class="prose">')[1]!.split("</article>")[0]!;
	assert.doesNotMatch(guide, /matching system image/i);
	assert.match(guide, /same version of Linux/i);
});

test("moving to another PC gives one choice of what to include in the saved file", () => {
	const guide = read("help/saving/index.html");
	const steps = guide.match(/<h2[^>]*>Save the computer<\/h2>\s*<ol>(.*?)<\/ol>/s)?.[1];
	assert.ok(steps, "the guide needs a sequence for saving a computer");
	const items = [...steps.matchAll(/<li>(.*?)<\/li>/gs)].map(match => match[1]!);
	assert.ok(items.some(item => item.includes("Include the whole system")));
	assert.ok(!items.some(item => item.includes("Include only my files and programs")),
		"the steps for moving a computer ask the reader to select the smaller copy too");
	assert.ok(guide.includes("Include only my files and programs"), "explain when the smaller copy can open");
});

test("file and keyboard guides name the controls implemented by the desktop", () => {
	const files = read("help/windows-files/index.html");
	for (const text of ["Downloads", "Save it on this PC"]) assert.ok(files.includes(text), text);
	const keys = read("help/keyboard/index.html");
	for (const text of ["Ctrl+Alt+End", "Ctrl+C", "Ctrl+V", "Use it on this PC too", "Alt+Shift+F1", "Escape"]) assert.ok(keys.includes(text), text);
});

test("desktop and text only have equal starting links with pictures", () => {
	const links = read("help/index.html").split("<a ").slice(1).map(s => s.split("</a>")[0]!);
	for (const slug of ["first-steps", "text-only"]) {
		assert.ok(links.some(a => a.includes(`href="/help/${slug}/"`) && a.includes("<picture>")), `illustrated start for ${slug}`);
	}
	assert.match(read("help/text-only/index.html"), /<h1[^>]*>[^<]*[Tt]erminal/);
});

test("the sidebar includes every reader guide and identifies the current one", () => {
	const current = "keyboard";
	const nav = read(`help/${current}/index.html`).split('<aside class="doc-index">')[1]?.split("</aside>")[0];
	assert.ok(nav);
	for (const slug of ["first-steps", "text-only", "setup-file", "programs", "windows-files", "internet", "keyboard", "commands", "speed", "saving", "computers", "privacy", "remove", "questions"]) {
		assert.ok(nav.includes(`href="/help/${slug}/"`), slug);
	}
	const selected = nav.split("<a ").slice(1).map(s => s.split(">")[0]!).filter(s => s.includes('aria-current="page"'));
	assert.equal(selected.length, 1);
	assert.ok(selected[0]!.includes(`href="/help/${current}/"`));
});

test("the setup file guide separates repeatable setup choices from documents", () => {
	const page = read("help/setup-file/index.html");
	for (const label of ["Save the setup file", ".bunix.json", "Use a setup file", "Install from this file", "Save to a file"]) assert.ok(page.includes(label), label);
	assert.match(page, /command/i);
	assert.match(page, /twice/i);
});

test("installed-app help explains the shortcuts and how to open a saved file", () => {
	const guide = read("help/questions/index.html").split('<article class="prose">')[1]!.split("</article>")[0]!;
	const manifest = JSON.parse(readFileSync(join(root, "app/page/manifest.webmanifest"), "utf8"));
	for (const shortcut of manifest.shortcuts) assert.ok(guide.includes(`“${shortcut.name}”`), shortcut.name);
	assert.match(guide, /\.bunix/);
	assert.ok(guide.includes("“Open a saved copy"), "give the browser route when a file has no association");
});

test("saved-copy dialogs explain network access and the requirements on the other PC", () => {
	const page = readFileSync(join(root, "app/page/index.html"), "utf8");
	assert.doesNotMatch(words.openWarning, /can't reach this PC/i);
	assert.match(words.openWarning, /password/i);
	assert.match(words.openRelay, /relay can reach/i);
	const save = page.split('<dialog id="d-save"')[1]!.split("</dialog>")[0]!;
	assert.doesNotMatch(save, /even when this version is long gone/);
	assert.match(save, /saved.file format/i);
});

test("the setup file documentation tells readers what a disk backup preserves", () => {
	const doc = readFileSync(join(root, "docs/setup-file.md"), "utf8");
	assert.doesNotMatch(doc, /back up your files and running machine/i);
	assert.match(doc, /save (?:your )?open documents/i);
});

test("the installed app has runnable shortcuts, a saved-copy association and a screenshot", () => {
	const manifest = JSON.parse(readFileSync(join(root,"app/page/manifest.webmanifest"),"utf8"));
	assert.equal(manifest.display, "standalone");
	const urls = manifest.shortcuts.map((s: { url: string }) => new URL(s.url,"https://site.test/mount/").href);
	assert.deepEqual(urls, ["https://site.test/mount/", "https://site.test/mount/?new", "https://site.test/mount/help/"]);
	assert.ok(manifest.file_handlers.some((h: {accept: Record<string,string[]>}) => Object.values(h.accept).flat().includes(".bunix")));
	assert.ok(manifest.screenshots.some((s: {src: string; sizes: string; label: string}) => s.src && s.sizes && s.label));
});

test("the packer rejects an invalid piece size before reading an image", () => {
	const packer = join(import.meta.dirname, "../../app/pack.ts");
	for (const key of ["PIECE_KIB", "IMAGE_PIECE_KIB"]) {
		for (const size of ["0", "-256", "12", "unknown"]) {
			const result = spawnSync(process.execPath, [packer], {
				env: { WORK: ".", OUT: ".", [key]: size }, encoding: "utf8", timeout: 4000,
			});
			assert.ifError(result.error);
			assert.equal(result.status, 1);
			assert.match(result.stderr, new RegExp(key + " must be a positive multiple of 256 KiB"));
		}
	}
});

test("the first-visit gate checks both builds, each pair and the full download", async () => {
	// @ts-expect-error: the benchmark module has no type declarations.
	const { checkPairs, joinBatches, pairBatch } = await import("../site/test/check-pairs.mjs");
	const builds = ["old", "new"];
	function run(goal: string, candidateMs: number, candidateBytes: number, features: string[]) {
		const choice = goal === "firefox" ? "recommended" : "text";
		const head = { builds, choice, mode: "pairs", pairs: 10, mbit: 20, rttMs: 40 };
		const median = [100000000, candidateBytes].map((bytesSinceAddress, i) => ({
			ms: i ? candidateMs : 100000, bytesSinceAddress, bytesSinceClick: bytesSinceAddress - 1000000,
		}));
		const rows = Array.from({ length: 10 }, (_, i) => (i % 2 ? [1, 0] : [0, 1]).map(arm => ({
			pair: i + 1, site: arm ? "B" : "A", build: builds[arm], hardware: { logicalProcessors: 4 },
			browser: "sample", recipe: features, marks: { answer: median[arm] },
		}))).flat();
		return [head, ...rows, { builds, pairs: 10, median }];
	}
	const firefox = (ms: number, bytes: number, features = ["desktop", "browser"]) => checkPairs("firefox", builds, run("firefox", ms, bytes, features));
	assert.doesNotThrow(() => firefox(109999, 249999999));
	assert.throws(() => firefox(110000, 249999999), /110 seconds/);
	assert.throws(() => firefox(109999, 250000000), /250 MB/);
	assert.throws(() => firefox(90000, 80000000, []), /missing desktop/);
	assert.doesNotThrow(() => checkPairs("text", builds, run("text", 110000, 110000000, [])));
	assert.throws(() => checkPairs("scene", builds, run("scene", 100000, 100000001, [])), /bytes exceed/);
	const reordered = run("text", 100000, 100000000, []);
	[reordered[3], reordered[4]] = [reordered[4]!, reordered[3]!];
	assert.throws(() => checkPairs("text", builds, reordered));
	const full = run("text", 100000, 100000000, []);
	const batches = Array.from({ length: 5 }, (_, i) => [
		{ ...full[0], batch: pairBatch(`trial/${2 * i + 1}-${2 * i + 2}`) }, ...full.slice(1 + 4 * i, 5 + 4 * i),
	]);
	assert.deepEqual(joinBatches(batches), full);
	assert.throws(() => joinBatches(batches.slice(0, 4)), /all ten pairs/);
	assert.throws(() => joinBatches([batches[0], ...batches]), /repeated/);
	assert.throws(() => pairBatch("trial/2-1"));
});

test("guest reads count a shared download piece once and clip the last chunk", async () => {
	// @ts-expect-error: the benchmark module has no type declarations.
	const { coverage } = await import("../site/test/disk-reads.mjs");
	const part = { bytes: 973, piece: 400 };
	assert.deepEqual(coverage(part, 100, new Set([0, 1, 9])), {
		chunks: 3, chunkBytes: 273, pieces: 2, pieceBytes: 573, wholeBytes: 973,
	});
	for (const i of [-1, 0.5, 10]) assert.throws(() => coverage(part, 100, new Set([i])), /outside/);
});

test("the read trace uses the layers of the installed selection", async () => {
	// @ts-expect-error: the benchmark module has no type declarations.
	const { verifyDisks } = await import("../site/test/disk-reads.mjs");
	const disks = ["base", "desktop", "browser", "list"];
	assert.doesNotThrow(() => verifyDisks(disks, { disks: { desktop: {}, base: {}, browser: {}, list: {} } }));
	assert.throws(() => verifyDisks(disks, { disks: { base: {}, desktop: {} } }), /every selected disk/);
});

test("the scene summary keeps the first request for each base piece before the answer", () => {
	const rows: [string, string][] = [
		["address", "/p/build/scene/stage.js"], ["install", "/p/build/scene/stage.js"],
		["install", "/c/base/1024k-0124"], ["ready", "/c/base/1024k-0124"],
		["ready", "/c/layer/1024k-0098"], ["prompt", "/c/base/1024k-0098"],
		["answer", "/c/base/1024k-0028"],
	];
	assert.deepEqual(sceneRequests(rows, "base", 1024 * 1024), {
		sceneFiles: 1, imagePieces: 2,
		firstRequest: { "1024k-0124": "install", "1024k-0098": "prompt", "1024k-0028": null },
	});
});

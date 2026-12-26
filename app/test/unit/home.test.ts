// SPDX-License-Identifier: 0BSD
// The setup controls in Chromium, with machine records and paused writes.
// These cases run without a Linux image.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = `
	import { Home } from "./app/src/home.ts";
	import { Menu } from "./app/src/menu.ts";
	import { Programs } from "./app/src/setup/programs.ts";
	import { Setup } from "./app/src/setup/setup.ts";
	import { Wizard } from "./app/src/setup/wizard.ts";
	import { newSetup } from "./app/src/setup/state.ts";
	import { PLAIN } from "./app/src/setup/recipe.ts";
	const first = { id: "a".repeat(32), system: "debian", title: "School", created: 1, used: 2, features: [] };
	const second = { ...first, id: "b".repeat(32), title: "Work", created: 2, used: 1 };
	const feature = { group: "code", packages: ["gcc"], needs: [], bytes: 1, space: 1, seconds: 1, packs: [] };
	const opened = [], saved = Promise.withResolvers();
	const session = Object.assign(new EventTarget(), {
		machine: null, record: first, state: "running", without: [], set: () => saved.promise,
		system: { features: { code: feature }, agent: { limits: { install: 1, remove: 1 } } }
	});
	const machines = { list: async () => [first, second], unfinished: async () => [] };
	const app = {
		machines, session, page: location.href, base: location.href, note() {}, look: { machine() {} },
		open(r) { opened.push(r.id); document.body.dataset.selection = "opened"; return new Promise(() => {}); },
		fail(f) { throw new Error(f.detail); }
	};
	const recipe = { format: 1, system: "debian", features: [], settings: PLAIN };
	const cut = { ...second, setup: newSetup(recipe) };
	const d = "1".repeat(64), system = {
		title: "Debian", memoryMiB: 256, diskGiB: 8, features: { code: feature }, agent: { limits: { settings: 5, install: 30 } },
		kernel: d, image: d, runtime: d, packs: []
	};
	const release = { system: "debian", parts: { [d]: { role: "kernel", bytes: 1 } }, systems: { debian: system } };
	app.content = { has: async () => false, bytes: () => saved.promise, hold: fn => fn() };
	const installs = [], drafts = [];
	app.newest = release;
	const welcome = () => {
		const w = new Wizard(document.getElementById("setup"), release, {
			browser: "Chromium", os: "Windows", memoryGiB: 4, free: 4e9, net: "", here: new Map(), rate: 1e6, slow: 1,
			saver: false, languages: ["en-US"], settings: PLAIN, warnings: [],
		}, { install: async r => { installs.push(r); }, openSaved() {}, remember: r => drafts.push(r) });
		document.body.dataset.view = "setup";
		w.go("welcome");
	};
	Object.assign(window, { first, second, machines, opened, saved, session, home: new Home(app), programs: new Programs(app), app, cut, release, recipe, setup: new Setup(app), installs, drafts, welcome, Menu });
`;

describe("machine choices in the browser", { skip: !process.env.CHROME }, () => {
	let browser: Browser, script: string, html: string, css: string;

	before(async () => {
		const bundle = await build({ absWorkingDir: root, stdin: { contents: fixture, resolveDir: root }, bundle: true, format: "esm", write: false });
		script = bundle.outputFiles[0]!.text;
		html = (await readFile(new URL("../../page/index.html", import.meta.url), "utf8"))
			.replace(/<link[^>]+>/g, "").replace("%BASE%app.js", "/fixture.js");
		css = (await Promise.all(["tokens", "base", "setup", "machine"].map((name) =>
			readFile(new URL(`../../../design/css/${name}.css`, import.meta.url), "utf8")))).join("\n");
		browser = await chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
	});
	after(async () => { await browser?.close(); });

	async function page(): Promise<Page> {
		const p = await browser.newPage({ viewport: { width: 360, height: 720 } });
		p.setDefaultTimeout(5000);
		await p.route("**/*", (r) => r.fulfill(r.request().url().endsWith("/fixture.js")
			? { contentType: "text/javascript", body: script }
			: { contentType: "text/html", body: html }));
		await p.goto("http://localhost/");
		await p.addStyleTag({ content: css });
		return p;
	}

	it("Enter opens the focused machine only once while its claim is pending", async () => {
		const p = await page();
		try {
			await p.evaluate("home.open()");
			assert.equal(await p.getByRole("button", { name: "Open: School" }).evaluate((b) => b === document.activeElement), true);
			await p.keyboard.press("Enter");
			await p.keyboard.press("Enter");
			assert.deepEqual(await p.evaluate("opened"), ["a".repeat(32)]);
			assert.equal(await p.evaluate("location.search"), `?m=${"a".repeat(32)}`);
		} finally { await p.close(); }
	});

	it("a setup finishing during the scan still appears exactly once", async () => {
		const p = await page();
		try {
			await p.evaluate(`(async () => {
				let ready = false;
				machines.list = async () => { const result = ready ? [first, second] : [second]; ready = true; return result; };
				machines.unfinished = async () => { const result = ready ? [] : [{ ...first, setup: {} }]; ready = true; return result; };
				await home.open();
			})()`);
			assert.deepEqual(await p.locator("#home h2").allTextContents(), ["School", "Work"]);
			assert.equal(await p.getByRole("button", { name: "Open: School" }).count(), 1);
		} finally { await p.close(); }
	});

	it("identical long names have distinct visible and spoken deletion targets", async () => {
		const p = await page();
		try {
			await p.evaluate(`(async () => { first.title = second.title = "A".repeat(64); await home.open(); })()`);
			const names = await p.locator("#home h2").allTextContents();
			assert.equal(new Set(names).size, 2);
			for (const name of names) assert.equal(await p.getByRole("button", { name: `Delete: ${name}`, exact: true }).count(), 1);
			assert.equal(await p.evaluate("document.documentElement.scrollWidth"), 360);
		} finally { await p.close(); }
	});

	it("opening a deletion question by keyboard puts focus on Cancel", async () => {
		const p = await page();
		try {
			await p.evaluate("home.open()");
			const remove = p.getByRole("button", { name: "Delete: Work", exact: true });
			await remove.focus();
			await p.keyboard.press("Enter");
			const question = p.getByRole("dialog", { name: 'Delete "Work"?' });
			await question.waitFor();
			assert.equal(await question.getByRole("button", { name: "Cancel" }).evaluate(b => b === document.activeElement), true);
			await p.keyboard.press("Escape");
			assert.equal(await remove.evaluate(b => b === document.activeElement), true);
		} finally { await p.close(); }
	});

	it("returning from Linux shows the same program change and its progress", async () => {
		const p = await page();
		try {
			await p.evaluate("programs.open()");
			await p.getByRole("checkbox", { name: "Programming tools" }).check();
			await p.getByRole("button", { name: "Apply", exact: true }).click();
			const bar = await p.locator("#setup-bar").elementHandle();
			assert.ok(bar);
			await p.getByRole("button", { name: "Back to Linux, keep going" }).click();
			await p.evaluate("programs.open()");
			assert.equal(await p.evaluate((b) => b === document.getElementById("setup-bar"), bar), true);
			assert.equal(await p.locator("#setup-title").evaluate((h) => h === document.activeElement), true);
			assert.equal(await p.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
		} finally { await p.close(); }
	});

	it("the full-drive notice survives a failed legacy repair", async () => {
		const p = await page();
		try {
			await p.evaluate(`(async () => {
				new Menu(app).watch(session);
				session.record = { ...first, recipe: { ...recipe, features: ["code"] } };
				session.machine = { exec: async ({ args }) => args.includes("look")
					? { exitCode: 0, stdout: "gcc", stderr: "" } : saved.promise };
				await programs.start(session);
			})()`);
			await p.getByRole("button", { name: "Finish removing" }).click();
			await p.evaluate(`(() => {
				const channel = new BroadcastChannel("web-disk:" + first.id + "/main");
				channel.postMessage({ type: "space", state: "stalled" });
				channel.close();
			})()`);
			await p.locator('#notice[data-id="space"]:not([hidden])').waitFor();
			await p.evaluate('saved.resolve({ exitCode: 2, stdout: "", stderr: "the repair timed out" })');
			const visible = await p.locator("#notice:not([hidden])").allInnerTexts();
			assert.match(visible.join(" "), /free up space/i);
			await p.evaluate(`(() => {
				const disk = new BroadcastChannel("web-disk:" + first.id + "/main");
				disk.postMessage({ type: "space", state: "ok" });
				disk.close();
			})()`);
			await p.getByRole("button", { name: "Check again" }).waitFor();
			assert.match(await p.locator("#notice").innerText(), /the repair timed out/);
		} finally { await p.close(); }
	});

	it("a second package command waits for a legacy removal", async () => {
		const p = await page();
		try {
			await p.evaluate(`(async () => {
				session.record = { ...first, recipe: { ...recipe, features: ["code"] } };
				session.set = async x => { Object.assign(session.record, x); };
				window.calls = [];
				session.machine = Object.assign(new EventTarget(), {
					exec: async ({ args }) => {
						if (args.includes("look")) return { exitCode: 0, stdout: "gcc", stderr: "" };
						if (args.includes("remove")) { calls.push("legacy remove"); return saved.promise; }
						return { exitCode: 0, stdout: "", stderr: "" };
					},
					ask: async (op, order) => { calls.push(order.args[2]); return saved.promise; }
				});
				await programs.start(session);
			})()`);
			await p.getByRole("button", { name: "Finish removing" }).click();
			assert.deepEqual(await p.evaluate("calls"), ["legacy remove"]);
			await p.evaluate("programs.open()");
			const feature = p.getByRole("checkbox", { name: "Programming tools" });
			if (await feature.isVisible() && await feature.isEnabled()) {
				await feature.check();
				await p.getByRole("button", { name: "Apply", exact: true }).click();
			}
			assert.deepEqual(await p.evaluate("calls"), ["legacy remove"]);
		} finally { await p.close(); }
	});

	it("a failed lookup of legacy removals stays visible", async () => {
		const p = await page();
		try {
			await p.evaluate(`(async () => {
				session.record = { ...first, recipe: { ...recipe, features: ["code"] } };
				session.machine = { exec: async () => ({ exitCode: 2, stdout: "", stderr: "cannot read package state" }) };
				await programs.start(session);
			})()`);
			const visible = await p.locator("#notice:not([hidden])").allInnerTexts();
			assert.match(visible.join(" "), /cannot read|check again|try again/i);
		} finally { await p.close(); }
	});

	it("a failed package check leaves Continue and the reason on the page", async () => {
		const p = await page();
		try {
			await p.evaluate(`(async () => {
				session.record = { ...first, change: { add: [], remove: [], audit: ["gcc"] } };
				session.set = async x => { session.record = { ...session.record, ...x }; };
				session.machine = { exec: async () => ({ exitCode: 2, stdout: "", stderr: "cannot read package state" }) };
				await programs.run(session.record.change);
			})()`);
			assert.match(await p.locator("#setup").innerText(), /Program changes are not finished/);
			assert.match(await p.locator("#setup").innerText(), /cannot read package state/);
			assert.equal(await p.getByRole("button", { name: "Continue", exact: true }).isVisible(), true);
			assert.deepEqual(await p.evaluate("session.record.change.audit"), ["gcc"]);
		} finally { await p.close(); }
	});

	it("Linux shows when a background program change needs an answer", async () => {
		const p = await page();
		try {
			await p.evaluate("programs.open()");
			await p.getByRole("checkbox", { name: "Programming tools" }).check();
			await p.getByRole("button", { name: "Apply", exact: true }).click();
			await p.getByRole("button", { name: "Back to Linux, keep going" }).click();
			await p.evaluate("saved.reject(new DOMException('full', 'QuotaExceededError'))");
			await p.locator("#notice:not([hidden])").getByRole("button", { name: "Show progress" }).click();
			assert.equal(await p.getByRole("button", { name: "Try again" }).isVisible(), true);
			assert.match(await p.locator("#setup .trouble").innerText(), /couldn't save any more/);
		} finally { await p.close(); }
	});

	it("opening a saved copy while a background change needs an answer shows the new Linux's programs", async () => {
		const p = await page();
		try {
			await p.evaluate("programs.open()");
			await p.getByRole("checkbox", { name: "Programming tools" }).check();
			await p.getByRole("button", { name: "Apply", exact: true }).click();
			await p.getByRole("button", { name: "Back to Linux, keep going" }).click();
			await p.evaluate("saved.reject(new DOMException('full', 'QuotaExceededError'))");
			await p.getByRole("button", { name: "Show progress" }).waitFor();
			await p.evaluate(`(() => {
				session.state = "gone";
				session.dispatchEvent(new CustomEvent("state", { detail: "gone" }));
				app.session = Object.assign(new EventTarget(), {
					state: "running", without: [], record: second,
					system: { features: { python: { ...session.system.features.code, packages: ["python3"] } }, agent: session.system.agent },
				});
			})()`);
			await p.evaluate("programs.open()");
			assert.equal(await p.getByRole("checkbox", { name: "Python", exact: true }).count(), 1);
			assert.equal(await p.getByRole("button", { name: "Try again" }).count(), 0);
		} finally { await p.close(); }
	});

	it("setting up another Linux uses the new recipe even when a different setup is unfinished", async () => {
		const p = await page();
		try {
			await p.evaluate(`(() => {
				machines.unfinished = async () => [cut];
				machines.create = async x => {
					window.created = x;
					document.body.dataset.selection = "created";
					return { ...x, used: 3 };
				};
				machines.startWith = () => saved.promise;
				void setup.install(release, { ...recipe, settings: { ...recipe.settings, title: "Music" } }, false, () => {}, true);
			})()`);
			await p.locator("body[data-selection]").waitFor({ state: "attached" });
			assert.deepEqual(await p.evaluate("opened"), []);
			assert.equal(await p.evaluate("created.setup.recipe.settings.title"), "Music");
			assert.notEqual(await p.evaluate("created.id"), "b".repeat(32));
		} finally { await p.close(); }
	});

	it("a failed first record write releases the new machine's claim", async () => {
		const p = await page();
		try {
			const result = await p.evaluate(`(async () => {
				let failure, attempted;
				machines.create = async x => {
					attempted = x.id;
					throw new DOMException("full", "QuotaExceededError");
				};
				app.fail = f => { failure = f.code; };
				await setup.install(release, recipe, false, () => {}, true);
				const held = await navigator.locks.request("bunix-machine-" + attempted, { ifAvailable: true }, lock => !lock);
				return [failure, held, app.claim?.held ?? false];
			})()`);
			assert.deepEqual(result, ["disk-full", false, false]);
		} finally { await p.close(); }
	});

	it("cancelling an unfinished setup waits if another tab has its files", async () => {
		const p = await page();
		try {
			await p.evaluate(`(() => {
				app.session = null;
				app.claim = { held: true, alone: async () => false, release() {} };
				machines.startWith = async () => ({ record: cut, release });
				machines.change = async (r, x) => ({ ...r, ...x });
				void setup.resume(cut);
			})()`);
			await p.getByRole("button", { name: "Cancel installation" }).click();
			await p.getByRole("button", { name: "Delete unfinished installation" }).click();
			await p.getByRole("dialog", { name: "Another tab is still using these files" }).waitFor();
			assert.equal(await p.getByRole("button", { name: "Try again" }).count(), 1);
		} finally { await p.close(); }
	});

	it("a picked setup file shows all its commands before the installation click", async () => {
		const p = await page();
		try {
			await p.evaluate("welcome()");
			const commands = ["printf '%s\\n' '<sample>'", `echo ${"a".repeat(400)} done`];
			const file = { bunix: 1, features: ["code"], settings: { title: "School", memoryMiB: 768 }, packages: ["make"], commands };
			const [chooser] = await Promise.all([p.waitForEvent("filechooser", { timeout: 5000 }), p.getByRole("button", { name: "Use a setup file" }).click()]);
			await chooser.setFiles({ name: "school.bunix.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file), "utf8") });
			const install = p.getByRole("button", { name: "Install from this file" });
			await install.waitFor();
			const review = await p.locator("#setup").innerText();
			for (const value of [...commands, "School", "768", "make"]) assert.ok(review.includes(value), value);
			assert.ok(review.indexOf(commands[0]!) < review.indexOf("Additional packages"));
			assert.match(review, /run (?:again|twice)/i);
			assert.equal(await p.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
			assert.deepEqual(await p.evaluate("[installs, drafts]"), [[], []]);
			await install.click();
			assert.deepEqual(await p.evaluate("installs.map(x => x.commands)"), [commands]);
		} finally { await p.close(); }
	});

	it("dropping a bad recipe names the field and leaves the welcome page usable", async () => {
		const p = await page();
		try {
			await p.evaluate("welcome()");
			const handled = await p.evaluate(() => {
				const data = new DataTransfer();
				data.items.add(new File(['{"bunix":1,"commands":[42]}'], "wrong.bunix.json", { type: "application/json" }));
				return !document.body.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
			});
			assert.equal(handled, true);
			await p.getByRole("alert").filter({ hasText: "$.commands[0]" }).waitFor();
			assert.deepEqual(await p.evaluate("[installs, drafts]"), [[], []]);
			assert.equal(await p.getByRole("button", { name: "Use a setup file" }).isVisible(), true);
		} finally { await p.close(); }
	});

	it("a setup file that fits the limit can be saved again after installation", async () => {
		const p = await page();
		try {
			await p.evaluate(`(() => {
				const commands = Array(20000).fill("printf '%s' 'this line is intentionally repeated'");
				const file = { bunix: 1, features: [], commands };
				window.originalBytes = new Blob([JSON.stringify(file)]).size;
				session.release = release;
				session.system = release.systems.debian;
				session.record = { ...first, recipe: { ...recipe, commands } };
				session.machine = {};
				app.programs = programs;
				app.offline = { state: { ready: false } };
				app.claim = { held: true };
				new Menu(app);
				document.body.dataset.view = "machine";
			})()`);
			assert.ok(await p.evaluate("originalBytes <= 1048576"));
			const download = p.waitForEvent("download", { timeout: 5000 }).then(d => d, () => null);
			await p.getByRole("button", { name: "More", exact: true }).click();
			await p.getByRole("button", { name: "Save the setup file" }).click();
			const saved = await download;
			assert.ok(saved, await p.locator("#notice-text").textContent() ?? "no download");
			const bytes = await readFile((await saved.path())!);
			assert.ok(bytes.length <= 1048576);
			assert.equal(JSON.parse(bytes.toString("utf8")).commands.length, 20000);
		} finally { await p.close(); }
	});

	it("the running machine exports its current features and advertised manual packages", async () => {
		const p = await page();
		try {
			await p.evaluate(`(() => {
				session.release = release;
				session.system = release.systems.debian;
				session.system.agent.limits.manual = 30;
				session.record = { ...first, features: ["code"], recipe: { ...recipe, packages: ["git"], commands: ["date"] } };
				session.machine = { exec: async () => ({ exitCode: 0, stdout: '{"ok":true,"packages":["git","make"]}', stderr: "" }) };
				app.programs = programs;
				app.offline = { state: { ready: false } };
				app.claim = { held: true };
				new Menu(app);
				document.body.dataset.view = "machine";
			})()`);
			await p.getByRole("button", { name: "More", exact: true }).click();
			const [download] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Save the setup file" }).click()]);
			assert.equal(download.suggestedFilename(), "school.bunix.json");
			const doc = JSON.parse(await readFile((await download.path())!, "utf8"));
			assert.deepEqual([doc.features, doc.packages, doc.commands], [["code"], ["git", "make"], ["date"]]);
		} finally { await p.close(); }
	});
});

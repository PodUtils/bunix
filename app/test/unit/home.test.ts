// SPDX-License-Identifier: 0BSD
// The start page and program controls in Chromium, with two machine records
// and a paused record write. These cases run without a Linux image.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright-core";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const fixture = `
	import { Home } from "./app/src/home.ts";
	import { Programs } from "./app/src/setup/programs.ts";
	const first = { id: "a".repeat(32), system: "debian", title: "School", used: 2, features: [] };
	const second = { ...first, id: "b".repeat(32), title: "Work", used: 1 };
	const feature = { group: "code", packages: ["gcc"], needs: [], bytes: 1, space: 1, seconds: 1, packs: [] };
	const opened = [], saved = Promise.withResolvers();
	const session = {
		record: first, state: "running", set: () => saved.promise,
		system: { features: { code: feature }, agent: { limits: { install: 1, remove: 1 } } }
	};
	const machines = { list: async () => [first, second], unfinished: async () => [] };
	const app = {
		machines, session, page: location.href, note() {}, look: { machine() {} },
		open(r) { opened.push(r.id); return new Promise(() => {}); },
		fail(f) { throw new Error(f.detail); }
	};
	Object.assign(window, { first, second, machines, opened, saved, session, home: new Home(app), programs: new Programs(app) });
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
		await p.route("**/*", (r) => r.fulfill(r.request().url().endsWith("/fixture.js")
			? { contentType: "text/javascript", body: script }
			: { contentType: "text/html", body: html }));
		await p.goto("http://bunix.test/");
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
});

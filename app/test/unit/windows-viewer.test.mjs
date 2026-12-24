// SPDX-License-Identifier: 0BSD
// Exercise the real viewer and pane. A port stands in for each machine owner.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { before, after, test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";

let browser, script;
before(async () => {
	const bundle = await build({
		stdin: {
			contents: [
				'export { WindowView } from "./app/src/windows/view.ts";',
				'export { PageLifetime } from "./app/src/windows/lifetime.ts";',
				'export { VERSION } from "./app/src/windows/protocol.ts";',
				'export { mount } from "./desktop/src/mount.ts";',
			].join("\n"),
			resolveDir: process.cwd(),
		},
		alias: { "unkernel-sdk": resolve(process.env.SDK ?? "app/.work", "sdk/js") },
		bundle: true, write: false, format: "iife", globalName: "viewerParts",
	});
	script = bundle.outputFiles[0].text;
	browser = await chromium.launch({ executablePath: process.env.CHROME });
});
after(async () => browser?.close());

async function fixture(t) {
	const page = await browser.newPage();
	t.after(() => page.close());
	await page.route("http://localhost/window", route => route.fulfill({
		contentType: "text/html", body: "<!doctype html><title>Review</title>",
	}));
	await page.goto("http://localhost/window");
	await page.addScriptTag({ content: script });
	await page.evaluate(async () => {
		const { WindowView, mount, PageLifetime, VERSION } = viewerParts;
		const info = { id: "x1", app: "editor", title: "Draft", width: 640, height: 480, icon: null };
		const target = { t: "surface", id: info.id, instance: "draft-one" };
		const attempts = [];
		const view = new WindowView(document.body, {
			confirmed() {}, lost() {}, ended() {}, again() {}, retry() {},
			load: async () => ({ mount }),
			another(info) { attempts.push(info.title); return window.allowPopup === true; },
		});
		const received = [];
		let host, seat;
		async function connect(instance = target.instance) {
			const documentTarget = { ...target, instance };
			const life = new PageLifetime();
			const lifetime = await life.ready;
			const control = new MessageChannel(), input = new MessageChannel();
			host = control.port1;
			seat = input.port1;
			const log = [];
			received.push(log);
			seat.onmessage = ({ data }) => {
				if (data.t === "input" && data.m.t === "key" && data.m.down) log.push(data.m.code);
			};
			host.onmessage = ({ data }) => {
				if (data.t !== "hello") return;
				host.postMessage({ t: "surface", info, instance, module: location.href, lifetime, version: VERSION }, [input.port2]);
				seat.postMessage({ t: "start", display: 1 });
				const root = { x: 0, y: 0, width: 640, height: 480 };
				seat.postMessage({ t: "pane", m: { t: "screen", screen: {
					width: 640, height: 480, stride: 2560, offset: 0, root, pixels: null, ring: null,
				} } });
				seat.postMessage({ t: "placed" });
			};
			view.connect(control.port2, "review", documentTarget);
		}
		window.trial = { view, received, attempts, connect,
			pause() { host.postMessage({ t: "paused" }); seat.close(); },
			endDialog(id) { host.postMessage({ t: "dialog-ended", instance: id }); },
			dialog(id) {
				host.postMessage({ t: "another", info: { ...info, title: id, id }, target: { ...target, id, instance: id } });
			},
		};
		await connect();
	});
	await page.waitForFunction(() => trial.view.ready);
	return page;
}

test("deliver keys once to the same document when its owner returns", async t => {
	const page = await fixture(t);
	await page.locator(".screen").focus();
	await page.keyboard.press("a");
	await page.waitForFunction(() => trial.received[0].length === 1);
	await page.evaluate(() => trial.pause());
	await page.waitForFunction(() => !trial.view.connected);
	await page.keyboard.press("b");
	await page.evaluate(() => trial.connect());
	await page.waitForFunction(() => trial.view.ready);
	await page.keyboard.press("c");
	await page.waitForFunction(() => trial.received[1].includes(46));
	const keys = await page.evaluate(() => trial.received);
	console.log("key-down codes at the first and second owners", JSON.stringify(keys));
	assert.deepEqual(keys.flat(), [30, 48, 46]);
});

test("an immediate click retries the same dialog", async t => {
	const page = await fixture(t);
	await page.evaluate(() => trial.dialog("save-as"));
	const button = page.locator(".toast button");
	await button.waitFor();
	await page.evaluate(() => { window.allowPopup = true; });
	await button.click();
	assert.deepEqual(await page.evaluate(() => trial.attempts), ["save-as", "save-as"]);
	assert.equal(await button.count(), 0);
});

test("keep the Open button for each refused dialog", async t => {
	const page = await fixture(t);
	for (const id of ["dialog-one", "dialog-two"]) {
		await page.evaluate(id => trial.dialog(id), id);
		await page.locator(".toast").getByText(id, { exact: false }).waitFor();
	}
	const offers = await page.locator(".toast div").allTextContents();
	console.log("offers after two refusals", JSON.stringify(offers));
	assert.equal(offers.length, 2);
});

test("keep a pending dialog available after the user reads its message", async t => {
	const page = await fixture(t);
	await page.clock.install();
	await page.evaluate(() => trial.dialog("save-as"));
	const button = page.locator(".toast button");
	await button.waitFor();
	await page.clock.fastForward(31_000);
	assert.equal(await button.count(), 1, "an unanswered dialog still has its Open button");
});

test("a refused retry keeps the offer until the guest dialog closes", async t => {
	const page = await fixture(t);
	await page.evaluate(() => trial.dialog("first"));
	const button = page.locator(".toast button");
	await button.click();
	assert.equal(await button.count(), 1);
	await page.evaluate(() => trial.endDialog("first"));
	await button.waitFor({ state: "detached" });
});

test("pending keys do not reach another document with the same X window ID", async t => {
	const page = await fixture(t);
	await page.locator(".screen").focus();
	await page.evaluate(() => trial.pause());
	await page.waitForFunction(() => !trial.view.connected);
	await page.keyboard.press("b");
	await page.evaluate(() => trial.connect("other-document"));
	await page.waitForFunction(() => trial.view.ready);
	await page.locator(".toast").getByText(/document changed/).waitFor();
	await page.keyboard.press("c");
	await page.waitForFunction(() => trial.received[1].includes(46));
	assert.deepEqual(await page.evaluate(() => trial.received), [[], [46]]);
});

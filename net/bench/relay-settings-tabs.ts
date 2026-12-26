// SPDX-License-Identifier: 0BSD
// Two tabs with the production worker. The page menu saves the setting. The fixture supplies Linux start orders.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { build } from "esbuild";
import { chromium, type Page } from "playwright-core";
// @ts-expect-error: this package has no types.
import { WebSocketServer } from "ws";
import { frame } from "../test/relay-settings-worker.ts";

const { outputFiles } = await build({
	entryPoints: ["app/src/net-worker.ts"], alias: { "unkernel-sdk": resolve("app/.work/sdk/js") },
	bundle: true, format: "esm", platform: "browser", write: false,
});
const menu = await build({
	stdin: { contents: 'import { Menu } from "./app/src/menu.ts"; import { getNote } from "./app/src/store.ts"; window.product = { Menu, getNote };', resolveDir: process.cwd() },
	bundle: true, format: "esm", platform: "browser", write: false,
});
const html = (await readFile("app/page/index.html", "utf8")).replaceAll("%BASE%", "/");
const server = createServer((req, res) => {
	if (req.url === "/worker.js") res.writeHead(200, { "content-type": "text/javascript" }).end(outputFiles[0]!.contents);
	else if (req.url === "/app.js") res.writeHead(200, { "content-type": "text/javascript" }).end(menu.outputFiles[0]!.text);
	else if (req.url === "/") res.writeHead(200, { "content-type": "text/html" }).end(html);
	else res.writeHead(404).end();
});
const ws = new WebSocketServer({ server });
const writes: string[] = [];
ws.on("connection", (socket: { send(b: Buffer): void; on(s: "message", f: (b: Buffer) => void): void }, request: { url: string }) => {
	socket.send(Buffer.from([3, 0, 0, 0, 0, 64, 0, 0, 0]));
	socket.on("message", b => {
		if (b[0] === 2) writes.push(request.url + " " + b.subarray(5).toString());
	});
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
	const context = await browser.newContext();
	const a = await context.newPage(), b = await context.newPage();
	async function start(page: Page, path: string) {
		await page.goto(url);
		await page.evaluate(path => {
			const worker = new Worker("/worker.js", { type: "module" });
			let peer: MessagePort;
			const road = (relay: string[]) => worker.postMessage({
				t: "road", file: null, relay, mirrors: {},
			});
			function startLinux() {
				road(app.relay);
				const { port1, port2 } = new MessageChannel();
				peer?.close();
				peer = port1;
				worker.postMessage({ t: "open", mac: "52:54:00:12:34:56" });
				worker.postMessage({ t: "guest", port: port2 }, [port2]);
			}
			const { Menu, getNote } = (window as unknown as { product: {
				Menu: new (app: object) => { do(action: string): Promise<void> };
				getNote(key: string): string[] | null;
			} }).product;
			const app = {
				offered: {}, get relay() { return getNote("relay") ?? ["ws://" + location.host + path]; },
				session: { setRelay: road, restart: startLinux }, hasRelay: true, note: console.error,
			};
			const menu = new Menu(app);
			startLinux();
			Object.assign(window, {
				openSettings() { return menu.do("relay"); },
				restart() { return menu.do("restart"); },
				async sendControl(bytes: number[]) {
					peer.postMessage({ t: "frames", f: [Uint8Array.from(bytes)] });
					await new Promise<void>(resolve => {
						peer.onmessage = e => { if (e.data.t === "paused") resolve(); };
						peer.postMessage({ t: "pause", id: 1 });
					});
					peer.postMessage({ t: "resume" });
				},
			});
		}, path);
	}
	const send = (page: Page, word: string) => page.evaluate(bytes =>
		(window as unknown as { sendControl(b: number[]): Promise<void> }).sendControl(bytes), Array.from(frame(word)));
	const waitWrite = async (expected: string) => {
		const end = Date.now() + 5000;
		while (!writes.includes(expected) && Date.now() < end) await sleep(20);
		assert.ok(writes.includes(expected), "the relay must receive " + expected);
	};
	await start(a, "/old");
	await start(b, "/old");
	await send(a, "first");
	await waitWrite("/old first");
	await a.evaluate("openSettings()");
	await a.locator("#relay").fill(url.replace("http:", "ws:") + "/new/");
	await a.locator("#relay-ok").click();
	await send(a, "old-tab");
	await waitWrite("/old old-tab");
	await send(b, "other-tab");
	await waitWrite("/old other-tab");
	await Promise.all([b.evaluate("restart()"), b.locator("#ask-yes").click()]);
	await send(b, "other-restart");
	await waitWrite("/new/ other-restart");
	await start(b, "/old");
	await send(b, "new-visit");
	await waitWrite("/new/ new-visit");
	await Promise.all([a.evaluate("restart()"), a.locator("#ask-yes").click()]);
	await send(a, "restart");
	await waitWrite("/new/ restart");
	assert.deepEqual(writes, ["/old first", "/old old-tab", "/old other-tab", "/new/ other-restart", "/new/ new-visit", "/new/ restart"]);
	console.log(browser.version(), "two tabs, active connection kept, saved setting selected on visit and restart");
} finally {
	await browser.close();
	ws.close();
	server.close();
}

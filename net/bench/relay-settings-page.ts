// SPDX-License-Identifier: 0BSD
// Run against the packed page with OUT, TEST_WORK, NODE_PATH_DIR and CHROME set.
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { main } from "../../app/test/case.ts";
import type { Tab } from "../../app/test/site.ts";
// @ts-expect-error: this package has no types.
import { WebSocketServer } from "ws";

const request = (tab: Tab, marker: string) =>
	tab.must("curl --noproxy '*' --max-time 10 -fsS http://192.0.2.1/" + marker);

async function checkStatus(tab: Tab, relay: "none" | "on" | "down"): Promise<void> {
	await tab.waitFor(`bunix.session.net?.relay === ${JSON.stringify(relay)}`);
	const online = await tab.p.evaluate(() => navigator.onLine);
	const state = online ? relay : "off";
	const text = { none: "Internet: limited", on: "Internet: on", down: "Internet: relay isn't responding", off: "Internet: off" };
	assert.equal(await tab.p.evaluate("document.getElementById('s-net').dataset.state"), state);
	assert.equal(await tab.p.textContent("#s-net"), text[state]);
}

async function restartWith(tab: Tab, relay: string): Promise<void> {
	await tab.p.click("#s-net");
	await tab.p.fill("#relay", relay);
	await tab.p.click("#relay-restart");
	await tab.p.evaluate("window.previousMachine = bunix.session.machine");
	await tab.p.click("#ask-yes");
	await tab.waitFor("bunix.session?.machine && bunix.session.machine !== window.previousMachine && bunix.session.state === 'running'", 100_000);
	const visibleNotice = await tab.p.evaluate<string, void>("document.getElementById('notice').hidden ? '' : document.getElementById('notice-text').textContent");
	assert.doesNotMatch(visibleNotice, /Your Linux is restarting/, "the restart notice clears when the machine runs");
}

let siteFileReads = 0;
await main({
	"relay-settings": {
		options: { first(req, res, path) {
			if (path === "/relay-list.json") {
				siteFileReads++;
				res.writeHead(503).end();
				return true;
			}
			if (path !== "/config.json") return false;
			const port = req.socket.localPort;
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ relay: `ws://localhost:${port}/old/`, relayFile: "relay-list.json" }));
			return true;
		} },
		async run(x) {
			const writes: string[] = [];
			const attempts: string[] = [];
			const ws = new WebSocketServer({
				server: x.s.server,
				verifyClient({ req }: { req: IncomingMessage }) {
					attempts.push(req.url!);
					return req.url !== "/refuse?region=west";
				},
			});
			ws.on("connection", (socket: {
				send(b: Buffer): void;
				on(event: "message", fn: (b: Buffer) => void): void;
			}, req: IncomingMessage) => {
				socket.send(Buffer.from([3, 0, 0, 0, 0, 64, 0, 0, 0]));
				socket.on("message", bytes => {
					if (bytes[0] !== 2) return;
					const marker = /^GET \/([a-z]+) HTTP\//.exec(bytes.subarray(5).toString())?.[1];
					if (!marker) return;
					const route = req.url!;
					writes.push(route + " " + marker);
					const reply = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${route.length}\r\n\r\n${route}`);
					socket.send(Buffer.concat([bytes.subarray(0, 5), reply]));
				});
			});
			try {
				const tab = await x.tab();
				await tab.p.evaluate(() => localStorage.setItem("bunix.relay", "{"));
				await tab.waitView("setup");
				await tab.p.evaluate("void bunix.first()");
				await tab.waitRunning();
				await tab.waitFor("bunix.session.net?.ways.length === 0");
				const withoutRelay = await tab.sh("curl --noproxy '*' --max-time 10 -fsS http://192.0.2.1/beforeclear");
				assert.equal(withoutRelay.exitCode, 7);
				assert.equal(siteFileReads, 0);
				assert.equal(attempts.length, 0);
				const other = await x.tab();
				await other.waitView("other");
				await tab.p.click("#s-net");
				assert.equal(await tab.p.evaluate("document.getElementById('relay-read-error').getClientRects().length > 0"), true);
				const saved = x.s.url.replace("http:", "ws:") + "new/";
				await other.p.evaluate(address => localStorage.setItem("bunix.relay", JSON.stringify([address])), saved);
				await tab.p.click("#relay-ok");
				assert.equal(await tab.p.evaluate(() => localStorage.getItem("bunix.relay")), JSON.stringify([saved]));
				await tab.p.click("#s-net");
				assert.equal(await tab.p.evaluate("document.getElementById('relay').value"), saved);
				assert.match(await tab.p.textContent("#relay-none") ?? "", /This page has no relay/);
				await tab.p.click("#d-relay button[value=close]");
				await other.p.evaluate(() => localStorage.setItem("bunix.relay", "{"));
				await tab.p.click("#s-net");
				assert.equal(await tab.p.evaluate("document.getElementById('relay-read-error').getClientRects().length > 0"), true);
				await tab.p.click("#relay-ok");
				assert.equal(await tab.p.evaluate(() => localStorage.getItem("bunix.relay")), null);
				x.note(`Unreadable setting. Curl exit ${withoutRelay.exitCode}. Site socket attempts ${attempts.length}. Site file requests ${siteFileReads}. Cleared in the dialog.`);
				// The released dialog also saves an empty list when the user clears the field.
				await tab.p.evaluate(() => localStorage.setItem("bunix.relay", "[]"));
				await restartWith(tab, "");
				await tab.waitFor("bunix.session.net?.ways.some(w => w.name === 'site')");
				await checkStatus(tab, "none");
				assert.equal(await request(tab, "before"), "/old/");
				await checkStatus(tab, "on");
				await tab.p.click("#s-net");
				assert.match(await tab.p.textContent("#d-relay") ?? "", /next start of Linux/);
				assert.match(await tab.p.textContent("#relay-none") ?? "", /This site's Wisp relay: working/);
				await tab.p.fill("#relay", saved);
				// A failed save must keep the old preference and the dialog.
				const original = await tab.p.evaluate(() => localStorage.getItem("bunix.relay"));
				await tab.p.evaluate(() => {
					const write = Storage.prototype.setItem;
					Storage.prototype.setItem = function (key, value) {
						if (key !== "bunix.relay") return write.call(this, key, value);
						Storage.prototype.setItem = write;
						throw new DOMException("Storage is full", "QuotaExceededError");
					};
				});
				await tab.p.click("#relay-ok");
				assert.equal(await tab.p.evaluate("document.getElementById('d-relay').open && !document.getElementById('relay-save-error').hidden"), true);
				assert.equal(await tab.p.evaluate(() => localStorage.getItem("bunix.relay")), original);
				await tab.p.click("#relay-ok");
				assert.equal(await request(tab, "saved"), "/old/");

				await tab.p.click("#s-net");
				assert.equal(await tab.p.evaluate("document.getElementById('relay').value"), saved);
				assert.match(await tab.p.textContent("#relay-none") ?? "", /This site's Wisp relay: working/);
				await tab.p.click("#relay-restart");
				assert.match(await tab.p.textContent("#ask-text") ?? "", /open programs will close/i);
				await tab.p.click("#d-ask button[value=close]");
				assert.equal(await request(tab, "cancelled"), "/old/");

				await tab.must("echo waiting >/tmp/relay-setting");
				await other.p.click("#take");
				assert.equal((await other.waitRunning()).how, "resumed");
				assert.equal(await other.must("cat /tmp/relay-setting"), "waiting");
				try {
					assert.equal(await request(other, "resumed"), "/new/");
				} catch (error) {
					const route = await other.sh("ip -4 route get 192.0.2.1 >/dev/null", "root", 5000).catch(() => null);
					const ways = await other.p.evaluate("bunix.session.net?.ways.map(w => w.name + ' ' + w.state)").catch(() => null);
					const newAttempts = attempts.filter(path => path === "/new/").length;
					x.note(`After the failed first request: route check exit ${route?.exitCode ?? "unknown"}, worker ways ${JSON.stringify(ways)}, new relay attempts ${newAttempts}, HTTP markers ${writes.length}.`);
					throw error;
				}

				const attemptsBefore = attempts.length, readsBefore = siteFileReads;
				await restartWith(other, x.s.url.replace("http:", "ws:") + "refuse?region=west");
				await other.waitFor("bunix.session.net?.ways.length === 1 && bunix.session.net.ways[0].name === 'own'");
				const failed = await other.sh("curl --noproxy '*' --max-time 45 -fsS http://192.0.2.1/refused");
				assert.ok(failed.exitCode === 7 || failed.exitCode === 56, `expected a connection failure, curl returned ${failed.exitCode}`);
				await checkStatus(other, "down");
				await other.p.click("#s-net");
				assert.match(await other.p.textContent("#relay-none") ?? "", /The relay you chose: no response/);
				await other.p.click("#d-relay button[value=close]");
				const tried = attempts.slice(attemptsBefore);
				assert.ok(tried.length > 0);
				assert.ok(tried.every(path => path === "/refuse?region=west"));
				assert.equal(siteFileReads, readsBefore);
				x.note(`Personal relay refused. Curl exit ${failed.exitCode}. Site socket attempts 0. Site file requests 0.`);

				await restartWith(other, "");
				assert.equal(await request(other, "restarted"), "/old/");
				assert.deepEqual(writes, ["/old/ before", "/old/ saved", "/old/ cancelled", "/new/ resumed", "/old/ restarted"]);
				x.note(writes.join(", "));
			} finally {
				for (const socket of ws.clients) socket.terminate();
				ws.close();
			}
		},
	},
});

// SPDX-License-Identifier: 0BSD
// Run on a packed site with the same settings as relay-settings-page.ts.
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { main, type Case } from "../../app/test/case.ts";

function returnWith(readFault: "denied" | "number"): Case {
	let siteFile = 0;
	const sockets: string[] = [];
	return {
		options: { first(req, res, path) {
			if (path === "/config.json") {
				res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
					relay: "ws://localhost:" + req.socket.localPort + "/site/",
					relayFile: "site-relays.json",
				}));
			} else if (path === "/site-relays.json") {
				siteFile++;
				res.writeHead(503).end();
			} else return false;
			return true;
		} },
		async run(x) {
			const record = (req: IncomingMessage, socket: Duplex) => { sockets.push(req.url!); socket.destroy(); };
			x.s.server.on("upgrade", record);
			try {
				const first = await x.first();
				await first.waitRunning();
				await first.must("echo persisted >/home/user/relay-return-check");
				await first.p.click("#s-net");
				const personal = x.s.url.replace("http:", "ws:") + "personal/";
				await first.p.fill("#relay", personal);
				await first.p.click("#relay-ok");
				assert.deepEqual(await first.p.evaluate(() => JSON.parse(localStorage.getItem("bunix.relay")!)), [personal]);
				await first.parked();
				x.b.kill("browser");
				await x.b.gone();
				await x.browser();
				// Count only traffic from the next browser process.
				sockets.length = 0;
				siteFile = 0;
				const returned = await x.tab(readFault === "number"
					? 'localStorage.setItem("bunix.relay", "123")'
					: `const originalGet = Storage.prototype.getItem;
					   window.allowRelayRead = () => { Storage.prototype.getItem = originalGet; };
					   Storage.prototype.getItem = function(key) {
						   if (key === "bunix.relay") throw new DOMException("Read denied", "SecurityError");
						   return originalGet.call(this, key);
					   };`);
				assert.equal((await returned.waitRunning()).how, "resumed");
				assert.equal(await returned.must("cat /home/user/relay-return-check"), "persisted");
				await returned.waitFor("bunix.session.net != null");
				assert.deepEqual(await returned.p.evaluate("bunix.session.net.ways"), []);
				const curl = await returned.sh("curl --noproxy '*' --max-time 8 -fsS http://192.0.2.1/check");
				assert.equal(curl.exitCode, 7);
				await returned.p.click("#s-net");
				assert.equal(await returned.p.evaluate("document.getElementById('relay-read-error').getClientRects().length > 0"), true);
				const restored = x.s.url.replace("http:", "ws:") + "repaired/";
				await returned.p.fill("#relay", restored);
				await returned.p.click("#relay-ok");
				await returned.waitFor("!document.getElementById('d-relay').open");
				if (readFault === "denied") await returned.p.evaluate("window.allowRelayRead()");
				assert.deepEqual(await returned.p.evaluate(() => JSON.parse(localStorage.getItem("bunix.relay")!)), [restored]);
				assert.deepEqual(await returned.p.evaluate("bunix.session.net.ways"), []);
				assert.equal(sockets.length, 0);
				assert.equal(siteFile, 0);
				await returned.p.click("#s-net");
				await returned.p.click("#relay-restart");
				await returned.p.evaluate("window.beforeRestart = bunix.session.machine");
				await returned.p.click("#ask-yes");

				await returned.waitFor("document.body.dataset.view === 'machine' && bunix.session.machine && " +
					"bunix.session.machine !== window.beforeRestart && bunix.session.state === 'running' && " +
					"bunix.session.net?.ways.length === 1 && bunix.session.net.ways[0].name === 'own'", 100_000);
				const refused = await returned.sh("curl --noproxy '*' --max-time 30 -fsS http://192.0.2.1/checkrepair");
				assert.ok([7, 56].includes(refused.exitCode!));
				await returned.waitFor("bunix.session.net.relay === 'down'");
				assert.ok(sockets.includes("/repaired/"));
				assert.ok(sockets.every(path => path === "/repaired/"));
				assert.equal(siteFile, 0);
				x.note("Saved file read. Curl exit 7. No relay traffic until restart. Only the repaired address was contacted. Relay down.");
			} finally { x.s.server.off("upgrade", record); }
		},
	};
}
await main({ denied: returnWith("denied"), number: returnWith("number") });

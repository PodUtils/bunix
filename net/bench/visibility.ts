// SPDX-License-Identifier: 0BSD
// Run against a packed site. Use the same browser settings as copy-crash.ts.
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";

const topic = "net-visibility-test";
const instrument = `{
	const bus = new BroadcastChannel(${JSON.stringify(topic)});
	const now = Date.now, timer = self.setTimeout.bind(self);
	let shift = 0, sent = false;
	Date.now = () => now() + shift;
	bus.onmessage = ({ data }) => {
		if (data === "advance") { shift += 30000; bus.postMessage("advanced"); }
	};
	self.addEventListener("message", ({ data }) => {
		if (sent && data.t === "wake") bus.postMessage("wake");
	});
	self.setTimeout = (fn, ms, ...args) => {
		if (sent && ms === 15000) {
			bus.postMessage("armed");
			return timer(fn, 600000, ...args);
		}
		return timer(fn, ms, ...args);
	};
	self.WebSocketStream = class {
		constructor(url) {
			const ours = new URL(url).pathname === "/connect/192.0.2.123/22111";
			this.closed = new Promise(resolve => { this.finish = resolve; });
			this.opened = Promise.resolve({
				readable: new ReadableStream({ start: c => { this.read = c; } }),
				writable: new WritableStream({ write: bytes => {
					if (ours && bytes.byteLength) { sent = true; bus.postMessage("payload"); }
				} })
			});
		}
		close() {
			if (!this.read) return;
			this.read.close();
			this.read = null;
			this.finish({ closeCode: 1000, reason: "" });
		}
	};
}`;
const site = await new TestSite({
	first(_req, res, name) {
		const headers = { "cross-origin-resource-policy": "same-origin" };
		if (name === "/config.json" || name === "/relay.json") {
			const value = name === "/config.json" ? { relayFile: "relay.json" }
				: { hosts: ["relay.invalid"], token: "fixture", expires: Date.now() + 3600_000 };
			res.writeHead(200, { ...headers, "content-type": "application/json" }).end(JSON.stringify(value));
			return true;
		}
		if (!/^\/p\/[a-f0-9]+\/net-worker\.js$/.test(name)) return false;
		const script = readFileSync(path.join(process.env.OUT!, name), "utf8");
		res.writeHead(200, { ...headers, "cross-origin-embedder-policy": "require-corp", "content-type": "text/javascript" }).end(instrument + "\n" + script);
		return true;
	},
}).start();

const dir = profile("visibility"), browser = await Chrome.launch(dir);
try {
	const tab = await Tab.open(browser, site, `{
		let visibility = "visible";
		Object.defineProperty(document, "visibilityState", { get: () => visibility });
		Object.defineProperty(document, "hidden", { get: () => visibility === "hidden" });
		globalThis.netVisible = v => {
			visibility = v ? "visible" : "hidden";
			document.dispatchEvent(new Event("visibilitychange"));
		};
		globalThis.netEvents = [];
		globalThis.netBus = new BroadcastChannel(${JSON.stringify(topic)});
		netBus.onmessage = e => netEvents.push(e.data);
	}`);
	await tab.waitView("front");
	await tab.p.click("#start");
	await tab.waitRunning();
	const result = tab.sh(`python3 - <<'PY'
import socket
with socket.create_connection(("192.0.2.123", 22111), timeout=10) as s:
	s.sendall(b"x")
	s.shutdown(socket.SHUT_WR)
	try:
		print("EOF" if s.recv(1) == b"" else "data")
	except ConnectionResetError:
		print("reset")
	except socket.timeout:
		print("timeout")
PY`);
	void result.catch(() => {});
	await tab.p.waitForFunction("netEvents.includes('armed')", null, { timeout: 30_000 });
	await tab.p.evaluate("netVisible(false); netBus.postMessage('advance')");
	await tab.p.waitForFunction("netEvents.includes('advanced')", null, { timeout: 5000 });
	await tab.p.evaluate("netVisible(true)");
	const r = await result, events = await tab.p.evaluate<string[], never>("netEvents.slice()");
	console.log(JSON.stringify({ guest: r.stdout.trim(), events }));
	assert.equal(r.exitCode, 0, r.stderr);
	assert.ok(events.includes("wake"), "returning to the page did not wake its network worker");
	assert.equal(r.stdout.trim(), "reset");
} finally {
	await browser.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}

// SPDX-License-Identifier: 0BSD
// The browser discards the hidden tab to save memory, as Memory Saver does,
// and the user comes back to it. A browser does not discard a tab that a
// debugger holds, so nothing is attached to the tab of Linux here: the page
// itself does the work, by a script that the test server adds to it, and
// tells the server. Only the browser's own page chrome://discards is driven.
//   node test/discard.ts

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { need } from "./chrome.ts";
import { profile, sleep, TestSite } from "./site.ts";

/** In the page: start Linux, type, save as after quiet seconds in the background, and report. */
const SCRIPT = `<script type="module">
const say = (x) => fetch("/test/say", { method: "POST", body: JSON.stringify(x) });
const until = async (f) => { for (;;) { try { const v = f(); if (v) return v; } catch {} await new Promise((r) => setTimeout(r, 50)); } };
const text = () => { const b = bunix.screen.term.buffer.active; let t = ""; for (let i = 0; i < b.length; i++) t += b.getLine(i).translateToString(true) + "\\n"; return t; };
await until(() => ["front", "machine"].includes(document.body.dataset.view));
const clicked = document.body.dataset.view === "front";
if (clicked) document.getElementById("start").click();
await until(() => document.body.dataset.view === "machine" && bunix.session.state === "running");
await until(() => /\\$ *\\n*$/.test(text().trimEnd() + " "));
if (clicked) { bunix.session.write("X=still; echo rea''dy\\r"); await until(() => /\\nready\\n/.test(text())); await bunix.session.keep(); }
else { bunix.session.write("echo $X-here\\r"); await until(() => /\\n(still)?-here\\n/.test(text())); }
await say({ clicked, discarded: document.wasDiscarded, how: bunix.session.how, why: bunix.session.why, still: /\\nstill-here\\n/.test(text()) });
</script>`;

const said: Record<string, unknown>[] = [];
const s: TestSite = await new TestSite({
	first(req, res, path): boolean {
		if (path === "/test/say") {
			let b = "";
			req.on("data", (d) => (b += d)).on("end", () => { said.push(JSON.parse(b)); res.writeHead(200).end(); });
			return true;
		}
		// The service worker is off here, so that each load gets the script.
		if (path === "/sw.js") return !!res.writeHead(404).end();
		if (path !== "/") return false;
		const page = readFileSync(join(need("OUT"), "index.html"), "utf8").replace("</body>", `${SCRIPT}</body>`);
		return !!res.writeHead(200, { "content-type": "text/html", "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" }).end(page);
	},
}).start();

const dir = profile("discard");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "Local State"), JSON.stringify({ internal_only_uis_enabled: true }));
const child = spawn(need("CHROME"), [`--user-data-dir=${dir}`, "--headless=new", ...(process.platform === "linux" ? ["--no-sandbox"] : []), "--no-first-run", "--disable-gpu", "--remote-debugging-port=0", s.url], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "disabled:" } });
const ws = new WebSocket(await new Promise<string>((ok) => {
	let e = "";
	child.stderr!.on("data", (b) => { const m = /DevTools listening on (ws:\S+)/.exec(e += b); if (m) ok(m[1]!); });
}));
await new Promise((r) => (ws.onopen = r));
let id = 0;
const calls = new Map<number, (r: { result?: any; error?: { message: string } }) => void>();
ws.onmessage = (m) => { const d = JSON.parse(m.data as string); calls.get(d.id)?.(d); };
const cdp = (method: string, params = {}, sessionId?: string): Promise<any> => new Promise((ok, no) => {
	calls.set(++id, (r) => (r.error ? no(new Error(`${method}: ${r.error.message}`)) : ok(r.result)));
	ws.send(JSON.stringify({ id, method, params, sessionId }));
});
const report = async (n: number) => {
	for (const end = Date.now() + 120_000; said.length < n;) {
		if (Date.now() > end) throw new Error(`the page did not report: ${JSON.stringify(said)}`);
		await sleep(100);
	}
	console.log(JSON.stringify(said[n - 1]));
	return said[n - 1]!;
};
let code = 1;
try {
	const a = await report(1);
	if (!a.clicked || a.discarded) throw new Error("the first visit is wrong");
	const { targetId } = await cdp("Target.createTarget", { url: "chrome://discards/" }), { sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true });
	const ev = async (e: string) => (await cdp("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
	const row = `const all = (r = document, o = []) => { for (const e of r.querySelectorAll("*")) { o.push(e); if (e.shadowRoot) all(e.shadowRoot, o); } return o; }; const tr = all().find((e) => e.tagName === "TR" && e.textContent.includes(${JSON.stringify(s.url)}));`;
	for (let i = 0; i < 100 && !(await ev(`(() => { ${row} return !!tr; })()`)); i++) await sleep(100);
	await ev(`(() => { ${row} [...tr.querySelectorAll("*")].filter((e) => /Urgent Discard/.test(e.textContent) && !e.children.length).at(-1)?.click(); })()`);
	let gone = "";
	for (let i = 0; i < 100 && !/discarded/i.test(gone); i++) {
		await sleep(100);
		gone = String(await ev(`(() => { ${row} return tr?.textContent.replace(/\\s+/g, " ").trim() ?? ""; })()`));
	}
	if (!/discarded/i.test(gone)) throw new Error(`the browser did not discard the tab: ${gone.slice(0, 300)}`);
	const { targetInfos } = await cdp("Target.getTargets"), old = targetInfos.find((t: { type: string; url: string }) => t.type === "page" && t.url.startsWith(s.url));
	await cdp("Target.activateTarget", { targetId: old.targetId });
	const c = await report(2);
	if (c.clicked || !c.discarded || c.how !== "resumed" || !c.still) throw new Error("the machine did not go on after the discard");
	console.log("PASS discard: the tab was discarded, and Linux went on with its shell and no question");
	code = 0;
} catch (e) {
	console.log(`FAIL discard: ${(e as Error).message}`);
} finally {
	await cdp("Browser.close").catch(() => {});
	await Promise.race([new Promise((r) => child.once("exit", r)), sleep(5000)]);
	child.kill("SIGKILL");
	await s.stop();
}
process.exit(code);

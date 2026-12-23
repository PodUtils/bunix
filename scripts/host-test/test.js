// SPDX-License-Identifier: 0BSD
// The results go into the table and into globalThis.hostTest, which
// scripts/host-test/run.mjs reads.
const results = {}, table = document.querySelector("#results");
function say(name, ok, text) {
	results[name] = { ok, text: String(text) };
	const row = table.insertRow();
	row.insertCell().textContent = name;
	row.insertCell().textContent = `${ok ? "yes" : "no"}: ${text}`;
	if (!ok) row.className = "bad";
}
const step = async (name, f) => {
	try {
		const [ok, text] = await f();
		say(name, ok, text);
	} catch (e) {
		say(name, false, e);
	}
};
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

if (!crossOriginIsolated && !sessionStorage.again) {
	sessionStorage.again = "1";
	await navigator.serviceWorker.register("sw.js");
	await navigator.serviceWorker.ready;
	location.reload();
	await new Promise(() => {});
}
const again = sessionStorage.again === "1";
await step("isolation", () => [crossOriginIsolated, again ? "after a second load, by the service worker" : "at the first load"]);
await step("JSPI", () => ["Suspending" in WebAssembly, navigator.userAgent.replace(/.*(Chrome\/[\d.]+)/, "$1")]);
await step("worker with shared memory and files", () => new Promise((done) => {
	const w = new Worker("worker.js"), b = new SharedArrayBuffer(8);
	new Int32Array(b)[0] = 41;
	w.onmessage = ({ data }) => done([data.shared && data.file, JSON.stringify(data)]);
	w.onerror = (e) => done([false, e.message || "the worker does not start"]);
	w.postMessage(b);
}));
const parts = await (await fetch("parts.json")).json();
await step("ranges", async () => {
	const r = await fetch(parts.name, { headers: { range: "bytes=1000000-1099999" } }), b = await r.arrayBuffer();
	return [r.status === 206 && hex(await crypto.subtle.digest("SHA-256", b)) === parts.range, `HTTP ${r.status}, ${b.byteLength} bytes`];
});
await step("a part of 16 MiB", async () => {
	const t = performance.now(), r = await fetch(parts.name), b = await r.arrayBuffer(), ms = performance.now() - t;
	return [hex(await crypto.subtle.digest("SHA-256", b)) === parts.sha256, `HTTP ${r.status}, ${(b.byteLength / ms / 1000).toFixed(1)} MB/s, Cache-Control ${r.headers.get("cache-control")}`];
});
await step("the relay", async () => {
	const r = await fetch("relay.json", { cache: "no-cache" });
	if (!r.ok) return [false, "the site has no relay.json"];
	const f = await r.json(), t = performance.now();
	const s = new WebSocketStream(`wss://${f.hosts[0]}/connect/example.com/80?token=${encodeURIComponent(f.token)}`, { signal: AbortSignal.timeout(20_000) });
	const { readable, writable } = await s.opened, w = writable.getWriter(), d = readable.getReader();
	await w.write(new TextEncoder().encode("GET / HTTP/1.1\r\nhost: example.com\r\nconnection: close\r\n\r\n"));
	const { value } = await d.read(), head = new TextDecoder().decode(value).split("\r\n")[0];
	s.close();
	return [head.startsWith("HTTP/1.1 200"), `${head} after ${(performance.now() - t).toFixed(0)} ms, the token ends in ${((f.expires - Date.now()) / 3.6e6).toFixed(0)} hours`];
});
globalThis.hostTest = results;

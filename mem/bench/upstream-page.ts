// SPDX-License-Identifier: 0BSD
// Gives the SDK's plain machine the parts of window.machine that the
// measurements use.
const q = new URLSearchParams(location.search);
const w = window as unknown as Record<string, unknown>;
const calls = new Map<number, (r: unknown) => void>();
let id = 0;
w.text = "";
w.events = [];
const dec = new TextDecoder();
const module = await WebAssembly.compileStreaming(fetch("unkernel.wasm"));
const worker = new Worker(new URL("upstream-worker.js", import.meta.url), { type: "module" });
const exec = (script: string) => new Promise((r) => {
	calls.set(++id, r);
	worker.postMessage({ exec: script, id });
});
worker.onmessage = ({ data: m }) => {
	if (m.out) w.text = String(w.text) + dec.decode(m.out, { stream: true });
	else if (m.up) w.machine = { state: "running", exec };
	else if (m.failed) w.failed = m.failed;
	else if (m.log) (w.events as unknown[]).push(m.log);
	else calls.get(m.id)?.(m.r);
};
const code = q.get("code");
worker.postMessage({
	module, image: new URL(q.get("image") ?? "img/debian.erofs", location.href).href, sizeMiB: Number(q.get("disk") ?? 2048),
	boot: { memoryMiB: Number(q.get("mem") ?? 512), ...(code ? { codeCacheMiB: Number(code) } : {}), ...(q.has("zram") ? { zram: true } : {}), ...(q.has("zswap") ? { zswap: true } : {}) },
});
export {};

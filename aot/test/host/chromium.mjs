// SPDX-License-Identifier: 0BSD
// The Chromium host of the system tests: a headless Chromium with its own
// profile on a real disk, driven over the DevTools protocol, with the page
// page.mjs. CHROMIUM names the browser. A killed machine is a closed tab.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { serve } from "./server.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One DevTools session over the WebSocket of the browser. */
class Browser {
	constructor(ws) {
		this.ws = ws;
		this.next = 1;
		this.calls = new Map();
		this.errors = [];
		ws.onmessage = (m) => {
			const d = JSON.parse(m.data);
			if (d.id) {
				const c = this.calls.get(d.id);
				this.calls.delete(d.id);
				d.error ? c.no(new Error(`${c.method}: ${d.error.message}`)) : c.yes(d.result);
			} else if (d.method === "Runtime.exceptionThrown") this.errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
			else if (d.method === "Target.detachedFromTarget" || d.method === "Inspector.targetCrashed") {
				for (const [id, c] of this.calls) if (c.session === (d.params.sessionId ?? d.sessionId)) { this.calls.delete(id); c.no(new Error("the page is gone")); }
			}
		};
	}

	send(method, params = {}, session) {
		const id = this.next++;
		return new Promise((yes, no) => {
			this.calls.set(id, { yes, no, method, session });
			this.ws.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
		});
	}
}

export async function chromiumHost(cfg) {
	const exe = process.env.CHROMIUM;
	if (!exe || !existsSync(exe)) throw new Error("set CHROMIUM to the browser");
	const server = await serve(cfg.src, { "/unkernel.wasm": cfg.bundle, "/image.erofs": cfg.image, ...Object.fromEntries((cfg.packs ?? []).map((f, i) => [`/pack${i}.wasm`, f])), ...(cfg.packages ? { "/packages.ext4": cfg.packages } : {}),
		...(cfg.golden ? { "/golden/golden.snap.gz": path.join(cfg.golden, "golden.snap.gz"), "/golden/golden.disk.gz": path.join(cfg.golden, "golden.disk.gz") } : {}) }, cfg.port);
	const profile = path.join(cfg.workdir, "profile");
	mkdirSync(profile, { recursive: true });
	const child = spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
		"--disable-background-networking", "--disable-component-update", "--disable-gpu", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
	const wsUrl = await new Promise((yes, no) => {
		let err = "";
		child.stderr.on("data", (b) => { err += b; const m = /DevTools listening on (ws:\S+)/.exec(err); if (m) yes(m[1]); });
		child.on("exit", () => no(new Error(`the browser ended: ${err.slice(-500)}`)));
	});
	const ws = new WebSocket(wsUrl);
	await new Promise((yes, no) => { ws.onopen = yes; ws.onerror = no; });
	const b = new Browser(ws);
	const { product } = await b.send("Browser.getVersion");
	const tabs = new Set();

	async function evaluate(tab, expression) {
		if (tab.closed) throw new Error("the tab is closed");
		const r = await b.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, tab.session);
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
		return r.result.value;
	}
	const call = (tab, name, ...args) => evaluate(tab, `host.${name}(${args.map((a) => JSON.stringify(a ?? null)).join(", ")})`);

	/** Each machine has a tab of its own. */
	async function openTab() {
		const { targetId } = await b.send("Target.createTarget", { url: server.url });
		const { sessionId } = await b.send("Target.attachToTarget", { targetId, flatten: true });
		const tab = { id: targetId, session: sessionId, closed: false };
		tabs.add(tab);
		await b.send("Runtime.enable", {}, sessionId);
		for (let i = 0; i < 200; i++) {
			if (await evaluate(tab, "globalThis.ready === true && crossOriginIsolated").catch(() => false)) return tab;
			await sleep(100);
		}
		throw new Error(`the page does not start: ${b.errors.join("\n")}`);
	}

	async function closeTab(tab) {
		if (tab.closed) return;
		tab.closed = true;
		tabs.delete(tab);
		await b.send("Target.closeTarget", { targetId: tab.id }).catch(() => {});
		await sleep(500);
	}

	const known = new Set(cfg.disks);
	return {
		name: product,
		/** MiB of all processes of the browser; a page that several share counts once (PSS). */
		pss() {
			const kids = new Map();
			for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
				try {
					const up = Number(readFileSync(`/proc/${p}/stat`, "utf8").replace(/^.*\) \S+ /s, "").split(" ")[0]);
					kids.set(up, [...(kids.get(up) ?? []), Number(p)]);
				} catch {}
			}
			let kib = 0;
			for (const todo = [child.pid]; todo.length;) {
				const p = todo.pop();
				todo.push(...(kids.get(p) ?? []));
				try {
					const rollup = readFileSync(`/proc/${p}/smaps_rollup`, "utf8");
					const match = /^Pss:\s+(\d+)/m.exec(rollup);
					if (!match) throw new Error("Missing browser process PSS");
					kib += Number(match[1]);
				} catch (error) {
					// A child can exit between the process list and the sample.
					if (p === child.pid || !["ESRCH", "ENOENT"].includes(error.code)) throw error;
				}
			}
			return Math.round(kib / 1024);
		},
		stats: server.stats,
		async makeDisk(name, from) {
			const tab = await openTab();
			await call(tab, "makeDisk", name, from);
			await closeTab(tab);
			known.add(name);
		},
		async installGolden(_dir, name) {
			const tab = await openTab();
			await call(tab, "installGolden", name);
			await closeTab(tab);
			known.add(name);
		},
		hasDisk: async (name) => known.has(name),
		async start(o) {
			const tab = await openTab();
			known.add(o.disk);
			try {
				await call(tab, "start", { ...o, packUrls: (o.packs ?? (cfg.packs ?? []).map((_, i) => i)).map((i) => `/pack${i}.wasm`), mem: o.mem ?? cfg.mem, cpus: o.cpus ?? cfg.cpus, imageSha256: cfg.imageSha256, cmdline: [cfg.cmdline, o.append].filter(Boolean).join(" ") });
			} catch (e) {
				await closeTab(tab);
				throw e;
			}
			return {
				console: () => call(tab, "console"),
				marks: () => call(tab, "marks"),
				stats: () => call(tab, "stats"),
				write: (s) => call(tab, "write", s),
				exec: (cmd, args, e) => call(tab, "exec", cmd, args, e),
				async exited(ms) {
					for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
						const k = await call(tab, "ended");
						if (k) { await closeTab(tab); return k; }
					}
					return null;
				},
				/** A closed tab: the guest hears nothing. */
				kill: () => closeTab(tab),
				async snapshot(name, s = {}) {
					const r = await call(tab, "snapshot", name, s.stop ?? true);
					if (s.stop ?? true) await closeTab(tab);
					return r;
				},
				usbPlug: () => call(tab, "usbPlug"),
				usbUnplug: () => call(tab, "usbUnplug"),
			};
		},
		async close() {
			await b.send("Browser.close").catch(() => {});
			await Promise.race([new Promise((r) => child.once("exit", r)), sleep(5000)]);
			child.kill("SIGKILL");
			server.close();
		},
	};
}

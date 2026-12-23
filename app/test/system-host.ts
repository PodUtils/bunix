// SPDX-License-Identifier: 0BSD
// The third host of the system tests (podos, web/test/system/run.mjs --host page):
// each machine runs in the real page of the product, started as a user
// starts it. The page has one machine for each origin, so each disk of a
// test gets an origin of its own: http://NAME.localhost.

import { createReadStream, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Tools } from "./fsck.ts";
import { Chrome, sleep, Tab, TestSite } from "./site.ts";
import { need } from "./chrome.ts";

interface Config {
	cmdline: string;
	cpus: number;
	mem: number;
	packages?: string;
	workdir: string;
}
interface Start {
	disk: string;
	cpus?: number;
	mem?: number;
	append?: string;
	net?: boolean;
	usb?: boolean;
	packages?: boolean;
	restore?: string;
}

const host = (disk: string) => `d-${disk.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

export async function pageHost(cfg: Config) {
	process.env.TEST_WORK ??= cfg.workdir;
	const tools = new Tools(), profile = join(cfg.workdir, "profile");
	const s = await new TestSite({
		first(req, res, path) {
			if (path === "/packages.ext4" && cfg.packages) {
				const size = statSync(cfg.packages).size, m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "")!, from = Number(m[1]), to = Math.min(Number(m[2]), size - 1);
				res.writeHead(206, { "content-range": `bytes ${from}-${to}/${size}`, "content-length": to - from + 1, etag: "\"p\"", "cross-origin-resource-policy": "same-origin" });
				return !!createReadStream(cfg.packages, { start: from, end: to }).pipe(res);
			}
			if (path.endsWith("/system-worker.js")) return !!res.writeHead(200, { "content-type": "text/javascript", "cross-origin-embedder-policy": "require-corp", "cross-origin-resource-policy": "same-origin" })
				.end(readFileSync(join(need("WORK"), "tools/system-worker.js")));
			return tools.first(req, res, path);
		},
	}).start();
	const b = await Chrome.launch(profile), at = (disk: string) => `http://${host(disk)}.localhost:${s.port}/`;
	const known = new Set<string>();
	/** Machines that the site's golden machine starts, as for a new user. */
	const golden = new Set<string>();

	/** Copy or remove the files of a machine, between the origins of two disks. */
	async function files(disk: string, op: string): Promise<unknown> {
		return tools.run(b, { url: at(disk) } as TestSite, op);
	}

	return {
		name: `the page, ${b.ctx.browser()?.version() ?? "Chromium"}`,
		stats: { get bytes() { return s.bytes; }, get requests() { return s.asked.length; } },
		hasDisk: async (name: string) => known.has(name),
		async makeDisk(name: string, from?: string) {
			known.add(name);
			await files(name, "remove");
			if (!from) return;
			tools.parts = [];
			const list = await files(from, "dump");
			const file = join(cfg.workdir, "copy.bin");
			writeFileSync(file, Buffer.concat(tools.parts));
			tools.serve = { file, list };
			await files(name, "fill");
		},
		async installGolden(_dir: string, name: string) {
			known.add(name);
			golden.add(name);
			await files(name, "remove");
		},
		async start(o: Start) {
			known.add(o.disk);
			const own = golden.has(o.disk), p = await b.ctx.newPage(), t = new Tab(p, { url: at(o.disk) } as TestSite);
			const boot = { memoryMiB: o.mem ?? cfg.mem, cpus: o.cpus ?? cfg.cpus, codeCacheMiB: 9, cmdline: [cfg.cmdline, o.append].filter(Boolean).join(" "), ...(o.usb ? { usb: true } : {}) };
			const hooks = own ? {} : { session: { cold: true, times: { sleepAfter: 1e12, quietHidden: 1e12, quietVisible: 1e12 } }, machine: { boot, vmWorker: "system-worker.js" }, extra: o.packages ? { packages: `${at(o.disk)}packages.ext4` } : {} };
			await p.addInitScript(`globalThis.bunixTest = ${JSON.stringify(hooks)}`);
			await p.goto(at(o.disk));
			await p.waitForFunction("['front', 'steps', 'machine', 'problem'].includes(document.body.dataset.view)", null, { timeout: 60_000, polling: 20 });
			if (await t.view() === "setup") await p.evaluate("void bunix.first()");
			const r = await t.waitRunning(180_000);
			if (o.restore && !own && r.how !== "resumed") {
				await p.close();
				throw new Error(`the snapshot was not used: ${r.why?.code}: ${r.why?.detail}`);
			}
			if (own && r.how !== "source") throw new Error(`the golden machine was not used: ${JSON.stringify(r.log)}`);
			let closed = false;
			const end = async () => {
				if (!closed) await p.close();
				closed = true;
				await sleep(300);
			};
			const m = "bunix.session.machine";
			return {
				console: () => (closed ? "" : t.text()),
				marks: async () => ({ login: null, prompt: null }),
				write: (x: string) => p.evaluate((x) => (globalThis as never as { bunix: { session: { write(x: string): void } } }).bunix.session.write(x), x),
				async exec(file: string, args: string[], e: { user?: string; timeout?: number }) {
					const q = await p.evaluate((x) => (globalThis as never as { bunix: { session: { machine: { ready: Promise<void>; exec(x: object): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: string | null }> } } } }).bunix.session.machine
						.ready.then(() => (globalThis as never as { bunix: { session: { machine: { exec(x: object): Promise<{ stdout: string; stderr: string; exitCode: number | null; signal: string | null }> } } } }).bunix.session.machine.exec(x)), { file, args, user: e.user, timeout: e.timeout });
					return { code: q.exitCode, signal: q.signal, out: q.stdout, err: q.stderr };
				},
				async exited(ms: number) {
					for (const stop = Date.now() + ms; Date.now() < stop; await sleep(200)) {
						if (await p.evaluate("bunix.session.state") !== "off") continue;
						await end();
						return "halt";
					}
					return null;
				},
				kill: end,
				async snapshot(_name: string, x: { stop?: boolean } = {}) {
					const t0 = Date.now(), f = await p.evaluate(`${m}.freeze()`) as { bytes: number };
					const ms = Date.now() - t0;
					if (x.stop === false) await p.evaluate(`${m}.resume()`);
					else {
						await p.evaluate(`${m}.release()`);
						await end();
					}
					return { ms, bytes: f.bytes };
				},
				usbPlug: () => p.evaluate(`${m}.ask("usb-plug").then(() => 0)`),
				usbUnplug: () => p.evaluate(`${m}.ask("usb-unplug").then(() => 0)`),
			};
		},
		async close() {
			await b.close();
			await s.stop();
		},
	};
}

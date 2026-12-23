// SPDX-License-Identifier: 0BSD
// A guest that uses the unkernel SDK, in Chromium. Our own runtime uses the
// same SDK, so it is this target with another directory (see own.mjs).
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "../lib/browser.mjs";
import { now, sha256, sha256File, sleep } from "../lib/host.mjs";
import { PROFILES } from "../lib/profiles.mjs";
import { startServer } from "../lib/server.mjs";
import { copyCold, dropCache, remove } from "../lib/system.mjs";

const PAGE = fileURLToPath(new URL("../page/", import.meta.url));

export class Unkernel {
	/**
	 * spec: { name, distro, dist, kernel, cpus, mem, flags }. dist is the
	 * directory of the SDK, relative to $BENCH_WORK/dist or absolute. Its
	 * directory "packs" can have packs (code translated ahead of time).
	 */
	constructor(spec, env) {
		this.spec = spec;
		this.env = env;
		this.distro = spec.distro;
		this.dist = join(env.work, "dist", spec.dist ?? "unkernel");
		if (spec.dist && isAbsolute(spec.dist)) this.dist = spec.dist;
		this.image = spec.image ?? join(env.work, `images/${spec.distro}.erofs`);
		this.tools = join(env.work, `images/tools-${spec.distro}.ext4`);
	}

	/** The hashes that identify what runs. */
	async identify() {
		const files = readdirSync(this.dist, { recursive: true }).map((f) => f.replaceAll("\\", "/")).filter((f) => /\.(mjs|wasm)$/.test(f)).sort();
		// With packs/packs.json the SDK gets its packs itself, in its own time.
		this.sdkPacks = existsSync(join(this.dist, "packs/packs.json"));
		this.packs = this.sdkPacks || this.spec.packs === "none" ? [] : files.filter((f) => /^packs\/[^/]+\.wasm$/.test(f)).map((f) => f.slice(6));
		const sums = [];
		for (const f of files) sums.push(`${await sha256File(join(this.dist, f))}  ${f}`);
		const sdk = sha256(sums.join("\n"));
		const image = await sha256File(this.image);
		const tools = readFileSync(`${this.tools}.sha256`, "utf8").trim();
		const page = sha256(readFileSync(join(PAGE, "main.mjs")));
		this.ids = { sdk, image, tools, page, kernel: await sha256File(join(this.dist, "unkernel.wasm")).catch(() => null) };
		return this.ids;
	}

	async #serve() {
		const { sdk, image, tools } = this.ids;
		this.paths = { sdk: `/sdk/${sdk.slice(0, 16)}/`, distro: `/image/${image.slice(0, 16)}`, tools: `/tools/${tools.slice(0, 16)}` };
		this.server = await startServer({ "/": PAGE, [this.paths.sdk]: this.dist, [this.paths.distro]: this.image, [this.paths.tools]: this.tools, "/xterm/": join(this.env.work, "dist/xterm") });
	}

	#url({ tools = false } = {}) {
		const p = this.env.profile;
		const o = {
			sdk: `${this.paths.sdk}web.mjs`,
			distro: this.paths.distro,
			xterm: "/xterm/xterm.mjs",
			...(this.spec.kernel ? { kernel: `${this.paths.sdk}${this.spec.kernel}` } : {}),
			...(tools ? { tools: this.paths.tools } : {}),
			...(this.packs.length ? { packs: this.packs.map((f) => `${this.paths.sdk}packs/${f}`) } : {}),
			// The rule of the unkernel page for the CPUs of the profile. The
			// page cannot know them on Windows, where Chromium counts all CPUs.
			...(this.spec.cpus || p.cpus ? { cpus: Number(this.spec.cpus ?? Math.max(1, Math.min(4, p.cpus.length >> 1))) } : {}),
			// A memory limit does not change navigator.deviceMemory. The SDK
			// gives 512 MiB to a guest on a device of 4 GB.
			memoryMiB: this.spec.mem ? Number(this.spec.mem) : p.deviceMemory === 4 ? 512 : undefined,
		};
		return `${this.server.origin}/index.html#${encodeURIComponent(JSON.stringify(o))}`;
	}

	/** Open the browser on about:blank. */
	async open(dataDir) {
		this.dataDir = dataDir;
		await this.#serve();
		try {
			this.browser = await launch({ chrome: this.env.chrome, profile: this.env.profile, dataDir, flags: this.spec.flags?.split(" ") ?? [] });
		} catch (e) {
			await this.server.close();
			throw e;
		}
	}

	/** Go to the page and wait for the first answered command. */
	async boot(options = {}) {
		const { page } = this.browser;
		const sent = this.server.stats.bytes;
		const t0 = now();
		await page.send("Page.navigate", { url: this.#url(options) });
		for (let i = 0; !(await page.evaluate("Boolean(globalThis.bench)").catch(() => false)); i++) {
			if (i > 3000) throw new Error("the page did not load");
			await sleep(10);
		}
		let info;
		try {
			info = await page.evaluate("bench.booted", 180_000);
		} catch (e) {
			const text = await page.evaluate("bench.console()", 5000).catch(() => "");
			throw new Error(`boot: ${e.message}\n${text.slice(-1500)}`);
		}
		// The checks start with the packs in use. The boot time does not wait.
		if (this.packs.length) info.packs = await page.evaluate("bench.packs()", 180_000);
		return { ...info, ms: info.marks.answered, hostMs: now() - t0, downloadBytes: this.server.stats.bytes - sent };
	}

	async exec(cmd, timeoutMs = 240_000) {
		const t0 = now();
		const r = await this.browser.page.evaluate(`bench.exec(${JSON.stringify(cmd)})`, timeoutMs);
		return { ...r, hostMs: now() - t0 };
	}

	/** The terminal of a product is already loaded when a person starts a program. */
	type = (file, args, keys) => this.browser.page.evaluate(`import("/xterm/xterm.mjs").then(() => bench.type(${[file, args].map((v) => JSON.stringify(v)).join()}, { ...${JSON.stringify(keys)}, start: performance.now() }))`, 600_000);

	/** The bytes that the server sent since the browser started. */
	sentBytes = () => this.server.stats.bytes;
	stats = () => this.browser.group.usage();
	cpuUs = () => this.browser?.group.cpuUs() ?? 0;
	limits = () => this.browser?.group.limits();

	guestStats = () => this.browser.page.evaluate("bench.stats()", 10_000);
	/** A build with packs that does not use them must not count as one that does. */
	checkGuest(stats) {
		const p = stats?.packs;
		if ((this.sdkPacks || this.packs.length) && (!p?.active || p.errors?.length)) throw new Error(`the packs were not in use: ${JSON.stringify(p)}`);
	}
	console = () => this.browser.page.evaluate("bench.console()", 5000);

	/** Stop the guest in the normal way, then the browser. */
	async shutdown() {
		try {
			return await this.browser.page.evaluate("bench.shutdown()", 60_000);
		} finally {
			await this.close();
		}
	}

	async close({ kill = false } = {}) {
		const b = this.browser;
		this.browser = null;
		try {
			if (b) this.left = await (kill ? b.kill() : b.close());
		} finally {
			await this.server?.close();
			this.server = null;
		}
	}

	/** Open the browser with a copy of the prepared profile, on a cold cache. */
	async openPrepared() {
		const dir = join(this.env.runDir, "profile");
		await copyCold(this.golden, dir);
		await this.open(dir);
	}
	async openEmpty() {
		const dir = join(this.env.runDir, "visit");
		await remove(dir);
		return this.open(dir);
	}
	async reopen() {
		await dropCache(this.dataDir);
		await this.open(this.dataDir);
	}

	/**
	 * Make the prepared profile, if there is none for these hashes: install
	 * the packages and copy the inputs, as the native root does. No limit
	 * applies and nothing is timed.
	 */
	async prepare() {
		const key = sha256(JSON.stringify([this.ids, this.spec.kernel, this.env.chromeVersion])).slice(0, 16);
		this.golden = join(this.env.work, "golden", `${this.spec.name.split("?")[0]}-${key}`);
		if (existsSync(this.golden)) return;
		this.env.log(`${this.spec.name}: prepare the guest`);
		const tmp = `${this.golden}.part`;
		await remove(tmp);
		mkdirSync(join(this.env.work, "golden"), { recursive: true });
		const env = this.env;
		this.env = { ...env, profile: PROFILES.P0 };
		try {
			await this.open(tmp);
			await this.boot({ tools: true });
			// The disks are in the order of page/main.mjs: image, data, tools.
			const mount = "mkdir -p /mnt/bench && mount -o ro /dev/wdc /mnt/bench";
			const r = await this.exec(`${mount} && sh /mnt/bench/prepare.sh`, 3_600_000);
			if (r.exit !== 0 || !r.stdout.endsWith("prepared\n")) throw new Error(`prepare: exit ${r.exit}\n${r.stdout}\n${r.stderr}\n${(await this.console()).slice(-1500)}`);
			await this.shutdown();
			// The second boot without the tools disk is the state of a run. It
			// also lets V8 store its code cache.
			await this.open(tmp);
			await this.boot();
			await this.exec("true");
			await this.shutdown();
		} catch (e) {
			await this.close({ kill: true }).catch(() => {});
			throw e;
		} finally {
			this.env = env;
		}
		renameSync(tmp, this.golden);
	}
}

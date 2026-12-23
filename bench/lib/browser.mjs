// SPDX-License-Identifier: 0BSD
// Start Chromium in its own group of processes, with a persistent profile. The
// storage of an incognito context is in memory, so this file never makes one.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { Cdp } from "./cdp.mjs";
import { sleep } from "./host.mjs";
import { Group } from "./system.mjs";

const FLAGS = [
	"--headless=new",
	"--no-first-run",
	"--no-default-browser-check",
	"--disable-background-networking",
	"--disable-component-update",
	"--disable-sync",
	"--password-store=basic",
	"--remote-debugging-port=0",
];
const TMPFS = 0x01021994;

/** The path of Chromium: the option, BENCH_CHROME, or the browsers of Playwright. */
export function findChrome(asked = process.env.BENCH_CHROME) {
	if (asked) return asked;
	const dir = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.HOME, ".cache/ms-playwright");
	const found = (existsSync(dir) ? readdirSync(dir) : []).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
		.map((d) => join(dir, d, "chrome-linux64/chrome")).find(existsSync);
	if (!found) throw new Error("no Chromium: use --chrome PATH or set BENCH_CHROME");
	return found;
}

export async function launch({ chrome, profile, dataDir, flags = [] }) {
	mkdirSync(dataDir, { recursive: true });
	if (statfsSync(dataDir).type === TMPFS) throw new Error(`${dataDir} is on a tmpfs: storage numbers would be false`);
	const portFile = join(dataDir, "DevToolsActivePort");
	rmSync(portFile, { force: true });
	const args = [...FLAGS, ...flags, `--user-data-dir=${dataDir}`];
	const group = new Group(profile);
	await group.start([chrome, ...args, "about:blank"]);
	let stderr = "";
	group.child.stderr.on("data", (b) => (stderr = (stderr + b).slice(-4000)));
	group.child.stdout.resume();
	try {
		for (let i = 0; !existsSync(portFile) || !readFileSync(portFile, "utf8").includes("\n"); i++) {
			if (i > 1200 || group.child.exitCode !== null) throw new Error(`Chromium did not start: ${stderr}`);
			await sleep(50);
		}
		const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
		const root = await Cdp.open(`ws://127.0.0.1:${port}${path}`);
		const version = await root.send("Browser.getVersion");
		const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
		const page = await Cdp.open(target.webSocketDebuggerUrl);
		return {
			group, page, root, version: version.product, v8: version.jsVersion, flags: args.filter((f) => !f.startsWith("--user-data-dir")),
			stderr: () => stderr,
			/** Close in the normal way, so that Chromium writes its databases. */
			async close() {
				await root.send("Browser.close", {}, 20_000).catch(() => {});
				return group.stop(20_000);
			},
			kill: () => group.stop(0),
		};
	} catch (e) {
		await group.stop(0);
		throw e;
	}
}

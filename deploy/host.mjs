// SPDX-License-Identifier: 0BSD
// The host of the site: its address, its Worker, and what is up now.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Fault, run, sha256 } from "./content.mjs";

const here = import.meta.dirname, LIVE = "https://bunix.ajam.dev/";

/**
 * The settings of the Worker for a test address: another name, its own address
 * at workers.dev, and no route. So a test can never take the address of the
 * public site. The name comes from the address and must begin with bunix-test.
 */
export function testSettings(text, address) {
	const { hostname } = new URL(address), name = hostname.split(".")[0];
	if (!/^bunix-test[a-z0-9-]*$/.test(name) || !hostname.endsWith(".workers.dev")) throw new Fault(`${address} is not a test address: https://bunix-test….workers.dev/`);
	const { routes, ...rest } = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
	return { ...rest, name, workers_dev: true };
}

/**
 * The host, for the public site or for a test address. With `commit`, the
 * Worker and its settings are those of that commit: the way back brings the
 * Worker of the old version too, and not only its files.
 */
export function host({ test, commit } = {}) {
	const url = test ? new URL(test).href : LIVE, base = test || commit ? join(here, ".then") : here;
	const of = (f) => (commit ? run("git", ["show", `${commit}:deploy/${f}`], { cwd: here }) : readFileSync(join(here, f), "utf8"));
	const worker = of("worker.ts"), text = of("wrangler.jsonc"), settings = test ? JSON.stringify(testSettings(text, test)) : text;
	if (base !== here) {
		rmSync(base, { recursive: true, force: true });
		mkdirSync(base);
		writeFileSync(join(base, "worker.ts"), worker);
		writeFileSync(join(base, "wrangler.jsonc"), settings);
	}
	/** A file of the site that is up; null when it is not there. */
	async function bytes(path) {
		for (let n = 1; ; n++) {
			const r = await fetch(new URL(path, url), { cache: "no-store" }).catch(() => null);
			if (r?.ok) return Buffer.from(await r.arrayBuffer());
			if (r?.status === 404) return null;
			if (n === 5) throw new Fault(`cannot read ${path} of the site that is up`);
			await new Promise((done) => setTimeout(done, n * 2000));
		}
	}
	return {
		url, bytes, test: !!test, out: join(base, "site"), worker: sha256(worker + text),
		json: async (path) => { const b = await bytes(path); return b && JSON.parse(b); },
		/** wrangler from its own lock file, and with no shell: the shell of Windows cuts an argument at its spaces. Gives what it wrote about its work. */
		wrangler(args) {
			const tmp = mkdtempSync(join(tmpdir(), "wrangler-")), said = join(tmp, "said.json");
			try {
				const r = spawnSync(process.execPath, [join(here, "node_modules/wrangler/bin/wrangler.js"), ...args], { cwd: base, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_OUTPUT_FILE_PATH: said } });
				if (r.status !== 0) throw new Fault(`wrangler ${args[0]}: exit ${r.status}`);
				return readFileSync(said, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		},
	};
}

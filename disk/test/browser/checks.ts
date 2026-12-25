// SPDX-License-Identifier: 0BSD
// Runs checks-worker.ts in a real Chromium, each check with its own profile.
//
//   CHROME=/path/to/chrome node disk/test/browser/checks.ts [--small] [PART OF A NAME...]
//
// "a full host" runs with a limit from the browser; with --small it runs a
// second time on a small file system that becomes full (Linux, sudo).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Recorder } from "../power/device.ts";
import { Chrome } from "./chrome.ts";
import { serve } from "./server.ts";

/** Runs in the page: persist() of a bucket is not in a worker. The answer depends on the browser; an error is a failure. */
const PERSIST = "the page asks to keep the disks";
const NAMES = [
	"open all files during garbage collection", "start the disk during garbage collection", "a flush runs on the other thread", "one owner", "the space goes back to the browser",
	"export and import through the page's channel", "export with a stale checkpoint copy", "machines have their own disks", "a restored disk takes the place of the old one", PERSIST, "a full host",
];
const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { small: { type: "boolean" } } });

let on: (path: string, body: string) => Promise<void> | void = () => {};
const { server, origin } = await serve((path, _, body) => on(path, body.toString()));
const root = mkdtempSync(join(tmpdir(), "web-disk-checks-"));
let failed = 0;

async function check(name: string, small: Recorder | null): Promise<void> {
	const profile = join(small?.mountPoint ?? root, "profile"), url = `${origin}/page?${name === PERSIST ? "call=src/place.ts:persistDisks" : "worker=test/browser/checks-worker.ts"}&check=${encodeURIComponent(name)}`;
	const t = performance.now(), b = new Chrome(profile, url, ["--js-flags=--expose-gc"]), filler = join(small?.mountPoint ?? root, "filler");
	const r = await new Promise<string>((done) => {
		const late = setTimeout(() => done("no answer in 150 s"), 150000);
		on = async (path, body) => {
			// The limit of the browser needs a connection that stays open; the second command of "free" removes it.
			if (path === "limit" && !small) await b.command(url, "Storage.overrideQuotaForOrigin", { origin, quotaSize: Number(body) });
			else if (path === "free" && small) rmSync(filler);
			else if (path === "free") await b.command(url, "Storage.overrideQuotaForOrigin", { origin });
			else if (path === "pass" || path === "fail" || path === "error") {
				clearTimeout(late);
				done(path === "pass" ? `ok ${body}` : body);
			}
		};
	});
	await b.kill();
	rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
	if (!r.startsWith("ok ")) failed++;
	console.log(`${r.startsWith("ok ") ? "ok" : "FAILED"} ${name}${small ? " (small file system)" : ""}, ${Math.round(performance.now() - t)} ms: ${r.replace(/^ok /, "")}`);
}

for (const name of NAMES) if (!positionals.length || positionals.some((p) => name.includes(p))) await check(name, null);
if (v.small) {
	const small = new Recorder(root, `small-${process.pid}`, 384 * 1048576);
	try {
		small.start("defaults", [0, 0, 0]);
		// Chromium gives an origin 60% of the complete size, whatever is free. The file system must be full
		// long before that, or the space of the filler does not help.
		writeFileSync(join(small.mountPoint, "filler"), new Uint8Array(230 * 1048576));
		await check("a full host", small);
	} finally {
		small.end();
	}
}
server.close();
server.closeAllConnections();
rmSync(root, { recursive: true, force: true });
process.exitCode = failed ? 1 : 0;

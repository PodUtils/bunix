// SPDX-License-Identifier: 0BSD
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chrome } from "../browser/chrome.ts";
import { serve } from "../browser/server.ts";

const done = Promise.withResolvers<{ path: string; body: string }>();
const { origin, server } = await serve((path, _, body) => done.resolve({ path, body: body.toString() }));
const profile = mkdtempSync(join(tmpdir(), "disk-cost-"));
const timer = setTimeout(() => done.reject(new Error("the disk check timed out")), 90000);
const worker = process.argv[2] === "space" ? "space-worker.ts" : "measure-worker.ts";
const browser = new Chrome(profile, origin + "/page?worker=test/review/" + worker);
try {
	const { path, body } = await done.promise;
	console.log(path, body);
	if (path !== "pass") process.exitCode = 1;
} finally {
	clearTimeout(timer);
	await browser.kill();
	server.close();
	server.closeAllConnections();
	rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}

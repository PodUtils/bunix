// SPDX-License-Identifier: 0BSD
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chrome } from "../browser/chrome.ts";
import { serve } from "../browser/server.ts";

const result = Promise.withResolvers();
const { server, origin } = await serve((path, _, body) => {
	if (path === "sample") console.log(body.toString());
	if (path === "pass") result.resolve(body.toString());
	else if (path === "fail" || path === "error") result.reject(new Error(body.toString()));
});
const profile = mkdtempSync(join(tmpdir(), "checkpoint-notice-"));
const route = process.argv[2] === "idle" ? "worker=test/review/checkpoint-idle-worker.mjs" : "call=test/review/checkpoint-notice.mjs:run";
const browser = new Chrome(profile, origin + "/page?" + route);
const limit = setTimeout(() => result.reject(new Error("no result in 60 seconds")), 60000);
try {
	console.log(await result.promise);
} finally {
	clearTimeout(limit);
	await browser.kill();
	server.closeAllConnections();
	server.close();
	rmSync(profile, { recursive: true, force: true });
}

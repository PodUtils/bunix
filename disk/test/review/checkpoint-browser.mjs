// SPDX-License-Identifier: 0BSD
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Chrome } from "../browser/chrome.ts";
import { part, serve } from "../browser/server.ts";

const [version, file, ranges, scratch] = process.argv.slice(2);
const result = Promise.withResolvers();
const { origin, server } = await serve((path, query, body) => {
	if (path === "setup") return { size: statSync(file).size, ranges: JSON.parse(readFileSync(ranges, "utf8")) };
	if (path === "bytes") return part(file, Number(query.get("at")), Number(query.get("length")));
	if (path === "pass") result.resolve(JSON.parse(body.toString()));
	if (path === "fail" || path === "error") result.reject(new Error(body.toString()));
});
const browser = new Chrome(join(scratch, "profile-" + version), origin + "/page?worker=test/review/checkpoint-worker.mjs");
const limit = setTimeout(() => result.reject(new Error("browser did not finish in five minutes")), 300000);
try {
	console.log(JSON.stringify({ backend: "OPFS", source: version, ...await result.promise }));
} finally {
	clearTimeout(limit);
	await browser.kill();
	server.closeAllConnections();
	server.close();
}

// SPDX-License-Identifier: 0BSD
// A registry of npm packages for one directory: NAME.json and FILE.tgz.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

createServer(async (req, res) => {
	const path = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
	const file = path.endsWith(".tgz") ? path.split("/").pop() : `${path.replaceAll("/", "+")}.json`;
	try {
		const body = await readFile(new URL(`packages/${file}`, import.meta.url));
		res.writeHead(200, { "Content-Type": path.endsWith(".tgz") ? "application/octet-stream" : "application/json" });
		res.end(body);
	} catch {
		res.writeHead(404, { "Content-Type": "application/json" });
		res.end("{}");
	}
}).listen(4873, "127.0.0.1");

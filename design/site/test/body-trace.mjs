// SPDX-License-Identifier: 0BSD
// Count the compressed body writes of the test server up to each mark.
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";

export function observeBodies(server, release) {
	const port = Number(new URL(server.url).port);
	const bodies = new Map();
	const starts = channel("http.server.request.start");
	function start({ request, response }) {
		if (request.socket.localPort !== port) return;
		const path = new URL(request.url, server.url).pathname;
		const write = response.write;
		response.write = function (part, ...args) {
			bodies.set(path, (bodies.get(path) ?? 0) + Buffer.byteLength(part));
			return write.call(this, part, ...args);
		};
	}
	starts.subscribe(start);
	return {
		atMark() {
			const roles = {};
			for (const [path, bytes] of bodies) {
				const [, directory, digest, file] = path.split("/");
				const role = directory === "c" ? (file === "release.json" ? "manifest" : release.parts[digest]?.role ?? "other content") :
					path.includes("/scene/") ? "scene" : "page";
				roles[role] = (roles[role] ?? 0) + bytes;
			}
			const total = Object.values(roles).reduce((sum, bytes) => sum + bytes, 0);
			assert.equal(total, server.count.bytes, "body counts must add up to the shared line counter");
			return { roles, files: Object.fromEntries(bodies), total };
		},
		close() { starts.unsubscribe(start); }
	};
}

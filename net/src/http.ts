// SPDX-License-Identifier: 0BSD
// The head of an HTTP/1 request of the guest.

export interface HttpRequest {
	method: string;
	path: string;
	/** `HTTP/1.1`: the client takes chunks and more answers on the connection. */
	one: boolean;
	close: boolean;
	host: string;
	range: string | null;
	/** The request can be answered with fetch(). */
	simple: boolean;
}

/** The longest head that is read. */
export const HEAD_MOST = 16 * 1024;

const latin1 = new TextDecoder("latin1");

/** The end of the head at the start of `bytes`, after its empty line; -1 when it is not complete. */
export function headEnd(bytes: Uint8Array): number {
	for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) {
		if (bytes[i + 1] === 10) return i + 2;
		if (bytes[i + 1] === 13 && bytes[i + 2] === 10) return i + 3;
	}
	return -1;
}

/** Read a head; null when it is not HTTP/1. */
export function parseHead(bytes: Uint8Array): HttpRequest | null {
	const lines = latin1.decode(bytes).split(/\r?\n/);
	const line = /^([A-Z]+) (\S+) HTTP\/1\.([01])$/.exec(lines[0]!);
	if (!line) return null;
	const headers = new Map<string, string>();
	for (const l of lines.slice(1)) {
		const colon = l.indexOf(":");
		if (colon > 0) headers.set(l.slice(0, colon).trim().toLowerCase(), l.slice(colon + 1).trim());
	}
	const method = line[1]!, one = line[3] === "1";
	const connection = headers.get("connection") ?? "";
	const path = line[2]!.replace(/^https?:\/\/[^/]*/i, "") || "/";
	const body = headers.has("transfer-encoding") || Number(headers.get("content-length") ?? 0) > 0;
	// A credential must go to the host that the guest named, not to a mirror.
	const secret = headers.has("authorization") || headers.has("cookie");
	// A range with a condition: without the condition the parts can differ, and
	// a page cannot send it. The answer is then the whole file, which is legal.
	const range = headers.get("range") ?? null;
	return {
		method, path, one,
		close: one ? /\bclose\b/i.test(connection) : !/keep-alive/i.test(connection),
		host: (headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase(),
		range: headers.has("if-range") || !range || !/^bytes=\d+-\d*$/.test(range) ? null : range,
		simple: (method === "GET" || method === "HEAD") && !body && !secret && path.startsWith("/"),
	};
}

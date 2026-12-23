// SPDX-License-Identifier: 0BSD
// The DNS messages (RFC 1035) that the page writes and reads.

import { NetError, type Answer } from "./transport.ts";

const A = 1, CNAME = 5, AAAA = 28, NXDOMAIN = 3;

/** A question for the addresses of `name`. Its id is 0, so that a cache can keep the answer. */
export function question(name: string, family: 4 | 6): Uint8Array {
	const labels = name.replace(/\.$/, "").split(".").map((l) => new TextEncoder().encode(l));
	const size = labels.reduce((n, l) => n + 1 + l.length, 1);
	if (size > 255 || labels.some((l) => !l.length || l.length > 63)) throw new NetError("ENOTFOUND", `${name}: not a name`);
	const out = new Uint8Array(12 + size + 4);
	out[2] = 1; // It wants recursion.
	out[5] = 1; // One question.
	let at = 12;
	for (const l of labels) {
		out[at++] = l.length;
		out.set(l, at);
		at += l.length;
	}
	out[at + 2] = family === 4 ? A : AAAA;
	out[at + 4] = 1;
	return out;
}

/** The addresses of an answer. It throws `ENOTFOUND` for a name that does not exist. */
export function addresses(message: Uint8Array, family: 4 | 6): Answer {
	const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
	let at = 12;
	const skipName = () => {
		for (;;) {
			const n = view.getUint8(at++);
			if (n >= 192) at++;
			if (!n || n >= 192) return;
			at += n;
		}
	};
	const answer: Answer = { addresses: [], ttl: 300 };
	let code: number;
	try {
		code = view.getUint8(3) & 15;
		for (let i = view.getUint16(4); i > 0; i--) {
			skipName();
			at += 4;
		}
		for (let i = view.getUint16(6); i > 0; i--) {
			skipName();
			const type = view.getUint16(at), size = view.getUint16(at + 8), data = at + 10;
			if (type === A || type === AAAA || type === CNAME) answer.ttl = Math.min(answer.ttl, view.getUint32(at + 4));
			if (type === A && family === 4 && size === 4) {
				answer.addresses.push(Array.from({ length: 4 }, (_, k) => view.getUint8(data + k)).join("."));
			} else if (type === AAAA && family === 6 && size === 16) {
				answer.addresses.push(Array.from({ length: 8 }, (_, k) => view.getUint16(data + 2 * k).toString(16)).join(":"));
			}
			at = data + size;
		}
	} catch {
		throw new NetError("EAGAIN", "the answer of the resolver is cut short");
	}
	if (code === NXDOMAIN) throw new NetError("ENOTFOUND", "no such name");
	if (code) throw new NetError("EAGAIN", `the resolver answered with code ${code}`);
	return answer;
}

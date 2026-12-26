// SPDX-License-Identifier: 0BSD
// Runs the maker of the guest that turns the Linux of a user (a tar, a saved
// container image, or the name of one) into volumes for the image store. The
// output has each volume after a line with its length (podos,
// docs/bunix-import.md). Each one goes into a file of its own, with its hash;
// the files worker reads them from there. The maker says the same hashes at
// its end, and only when all agree, the result counts.

import { MAX_LAYERS } from "../systems/layers.ts";
import { CodedError } from "../../mem/src/codes.ts";
import type { Vm } from "../../mem/src/vm.ts";
import type { Digest } from "./release.ts";
import { lines } from "./run-lines.ts";
import { Sha256 } from "./sha256.ts";

export interface ImportOrder {
	id: number;
	/** An archive of the user, or the name of a container image. */
	source: Blob | string;
	/** The place of the volumes: files 0, 1, 2 in imports/PLACE of the bucket. */
	place: string;
	/** End the maker when it writes nothing for this long (ms). */
	silence: number;
}
export interface ImportInfo {
	/** As /etc/os-release has them: fedora, 43, "Fedora Linux 43". */
	id: string;
	version: string;
	title: string;
}
/** The distribution fields shared by a maker result and a whole backup. */
export function readImportInfo(value: unknown): ImportInfo | null {
	if (!value || typeof value !== "object") return null;
	const { id, version, title } = value as Partial<ImportInfo>;
	if (typeof id !== "string" || !/^[a-z0-9]{1,40}$/.test(id)) return null;
	if (typeof version !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(version)) return null;
	if (typeof title !== "string" || !title.trim() || title.length > 160 || /[\x00-\x1f\x7f-\x9f]/.test(title)) return null;
	return { id, version, title };
}

export type ImportEnd = ({ ok: true; volumes: number } & ImportInfo) | { ok: false; code: string; detail: string };

/** One volume on its way to the drive. */
export interface Sink {
	write(b: Uint8Array): void;
	/** Its bytes are on the drive now. */
	end(): void;
}
export interface Volume {
	bytes: number;
	sha256: Digest;
}

/** Split the output of the maker. Report the bytes written by each call. A cut anywhere is an error. */
export async function volumes(from: ReadableStream<Uint8Array>, open: (n: number, bytes: number) => Promise<Sink>, on: (bytes: number) => void = () => {}): Promise<Volume[]> {
	const bad = (why: string) => new CodedError("content-damaged", `the maker: ${why}`), out: Volume[] = [], r = from.getReader();
	let head = "", left = 0, size = 0, sink: Sink | null = null, hash = new Sha256();
	for (;;) {
		const { value, done } = await r.read();
		if (done) break;
		for (let at = 0; at < value.length;) {
			if (!sink) {
				const c = String.fromCharCode(value[at++]!);
				if (c !== "\n") {
					head += c;
					if (!/^[1-9]\d{0,15}$/.test(head)) throw bad("a length that is none");
					continue;
				}
				size = left = Number(head);
				if (!head || !Number.isSafeInteger(size)) throw bad("a length that is none");
				head = "";
				hash = new Sha256();
				if (out.length > MAX_LAYERS) throw bad("too many system volumes");
				sink = await open(out.length, size);
				continue;
			}
			const b = value.subarray(at, at + Math.min(left, value.length - at));
			sink.write(b);
			hash.update(b);
			at += b.length;
			left -= b.length;
			on(b.length);
			if (left) continue;
			sink.end();
			sink = null;
			out.push({ bytes: size, sha256: hash.hex() });
		}
	}
	if (sink || head) throw bad("the output was cut");
	return out;
}

/** What the maker does now, and how much of it is done in percent, when it knows. Null: another line. */
export function farOf(line: string): { what: string; percent: number | null } | null {
	const m = /^@ ([a-z]+)(?: (\d{1,2}))?$/.exec(line);
	return m && { what: m[1]!, percent: m[2] ? Number(m[2]) : null };
}

/** A result claims success or failure even when its other fields are incomplete. */
function claimsResult(line: string): boolean {
	try {
		return Object.hasOwn(JSON.parse(line), "ok");
	} catch {
		return false;
	}
}

/** The last line of the maker. Null: it is no result. */
export function resultOf(line: string): ({ ok: true; layers: Volume[] } & ImportInfo) | { ok: false; code: string; detail: string } | null {
	try {
		const x = JSON.parse(line) as Record<string, unknown>, word = (k: string) => typeof x[k] === "string";
		if (x.ok === false && word("code") && word("detail")) return { ok: false, code: x.code as string, detail: (x.detail as string).slice(0, 300) };
		const info = readImportInfo({ id: x.id, version: x.version, title: typeof x.title === "string" ? x.title.slice(0, 160) : null });
		if (x.ok !== true || !info || !Array.isArray(x.layers) || !x.layers.length) return null;
		if (x.arch !== "arm64" && x.arch !== "aarch64") {
			return { ok: false, code: "architecture", detail: "the maker did not identify a 64-bit ARM system" };
		}
		return { ok: true, ...info, layers: x.layers as Volume[] };
	} catch {
		return null;
	}
}

export function runImport(vm: Vm, o: ImportOrder, open: (n: number, bytes: number) => Promise<Sink>, tell: (line: string) => void, on: (bytes: number) => void): Promise<ImportEnd> {
	return vm.session(async () => {
		const p = await vm.kernel.spawn("/usr/bin/python3", ["-I", "/usr/lib/podos/guest-import", typeof o.source === "string" ? o.source : "-"], { pty: false, user: "root" });
		let silent = false, last = performance.now(), end = "", results = 0, fault: unknown = null;
		const reading = new AbortController();
		const heard = () => { last = performance.now(); }, stop = () => {
			reading.abort();
			p.kill("SIGKILL");
			void p.close().catch(() => {});
		};
		const watch = setInterval(() => {
			if (performance.now() - last < o.silence) return;
			silent = true;
			stop();
		}, 1000);
		// The archive can end before the maker has read all of it: then the maker says why, and not the pipe.
		let readBytes = 0;
		const count = new TransformStream<Uint8Array, Uint8Array>({ transform(b, c) {
			readBytes += b.byteLength;
			heard();
			c.enqueue(b);
		} });
		const input = (typeof o.source === "string" ? p.stdin.close() : o.source.stream().pipeThrough(count).pipeTo(p.stdin as unknown as WritableStream<Uint8Array>, { signal: reading.signal })).then(() => true, () => false);
		try {
			const [got] = await Promise.all([
				volumes(p.stdout, open, (n) => { heard(); on(n); }).catch((e: unknown) => {
					fault = e;
					stop();
					return [];
				}),
				lines(p.stderr, (l) => {
					heard();
					end = l;
					if (l.trimStart().startsWith("{")) {
						if (claimsResult(l)) results++;
					} else tell(l);
				}),
			]);
			await p.ended;
			if (fault) throw fault;
			if (results > 1) throw new CodedError("content-damaged", "the maker gave more than one result");
			const r = resultOf(end);
			if (r?.ok === false) return r;
			if (!r || silent || p.exitCode !== 0) throw new CodedError("guest-silent", silent ? `the maker said nothing for ${o.silence / 1000} s` : `the maker ended with ${p.exitCode}: ${end.slice(0, 200)}`);
			const sent = await input;
			if (silent) throw new CodedError("guest-silent", "the maker stopped responding while reading the source");
			if (typeof o.source !== "string" && (!sent || readBytes !== o.source.size)) {
				return { ok: false, code: "file-read", detail: "Setup could not read the whole file. Choose the file again and retry." };
			}
			if (!sent) throw new CodedError("content-damaged", "setup could not close the maker input");
			if (r.layers.length !== got.length || got.some((v, i) => v.bytes !== r.layers[i]!.bytes || v.sha256 !== r.layers[i]!.sha256)) throw new CodedError("content-damaged", "the volumes are not those of the maker");
			return { ok: true, id: r.id, version: r.version, title: r.title, volumes: got.length };
		} finally {
			reading.abort();
			clearInterval(watch);
		}
	});
}

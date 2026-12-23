// SPDX-License-Identifier: 0BSD
// A copy of a disk in a directory of the user, on any drive, that is kept up
// to date. The disk is a log: a segment only grows until the collector
// empties it. So an update writes the new parts of the segments and a
// checkpoint, and nothing of the rest.
//
//   seg-N-BORN-FROM-SEQ-RANDOM.bin   bytes FROM and up of segment N
//   ckpt-SEQ-RANDOM.bin              the checkpoint
//   index-a.json, index-b.json
//
// No file changes after it is written, except the two index files, and these
// are replaced in turn, as the last step of an update. An index names all
// files of one state with their hashes. A file goes only when neither index
// needs it. So at each moment the directory has a complete copy, also when
// the drive is unplugged during an update, or a cloud service has not sent
// all files yet: then the older index is the good one.
//
// The browser does not tell when a file is on the medium. A drive that is
// pulled out can lose the files of the newest update, and not those of the
// one before, if some time is between the two. The caller gives it this time.
//
// One disk has the directory, and one writer at a time. Another disk or
// another writer is an error, not a mix.

import { CorruptDiskError, errorName, readFully, writeFully, type Backend, type Home } from "./backend.ts";
import { readCkptHead } from "./ckpt.ts";
import { Codec } from "./codec.ts";
import { SegDisk } from "./disk.ts";
import { CKPT, CURRENT, SUPER, segName } from "./format.ts";
import type { Staged } from "./home.ts";
import { newId, type DiskRef } from "./machine.ts";
import { fix } from "./moment.ts";
import { VERSION, mustKnow } from "./slots.ts";
import { writeSuper, type Point } from "./super.ts";

/** A directory of the user. */
export interface UserDir {
	list(): Promise<string[]>;
	/** Null: there is no such file. */
	size(name: string): Promise<number | null>;
	read(name: string, at: number, n: number): Promise<Uint8Array>;
	/** The file has the new content only when this resolves. Until then it is as it was, or it is not there. */
	write(name: string, pieces: AsyncIterable<Uint8Array>): Promise<void>;
	remove(name: string): Promise<void>;
}

interface Piece {
	file: string;
	from: number;
	to: number;
	/** SHA-256 (Chain). */
	hash: string;
}

interface Segment {
	n: number;
	born: number;
	pieces: Piece[];
}

export interface CopyIndex {
	seq: number;
	version: number;
	refuse: number;
	/** ms since the epoch. */
	saved: number;
	/** What the caller wants to know about the machine. */
	about: unknown;
	disk: { id: string; line: number; uid: string; size: number; segment: number; identity: string; refuse: number; point: Point };
	ckpt: { file: string; bytes: number; hash: string };
	segments: Segment[];
}

export interface CopyReport {
	/** Bytes and files that this update wrote, and bytes of the complete copy. */
	bytes: number;
	files: number;
	all: number;
	saved: number;
}

/** The folder has the copy of another disk. It is replaced only if the user says so. */
export class OtherCopyError extends Error {
	override name = "OtherCopyError";
}

const INDEX = ["index-a.json", "index-b.json"] as const, OURS = /^(?:seg-\d+-\d+-\d+|ckpt)-(\d+)-[0-9a-f]{8}\.bin$/;
const STEP = 1048576;

const enc = new TextEncoder(), dec = new TextDecoder();
const damaged = (why: string) => new CorruptDiskError(`the copy in the folder is damaged: ${why}`);
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));

/** One hash for bytes that come in steps of STEP: that of the hashes of all steps. */
class Chain {
	#all: Uint8Array[] = [];
	async add(b: Uint8Array): Promise<void> {
		this.#all.push(await sha256(b));
	}
	async end(): Promise<string> {
		const all = new Uint8Array(this.#all.length * 32);
		this.#all.forEach((h, i) => all.set(h, i * 32));
		return hex(await sha256(all));
	}
}

async function hashOf(b: Uint8Array): Promise<string> {
	const c = new Chain();
	for (let at = 0; at < b.length; at += STEP) await c.add(b.subarray(at, at + STEP));
	return c.end();
}

async function readIndex(dir: UserDir, name: string): Promise<CopyIndex | null> {
	const size = await dir.size(name);
	if (!size) return null;
	const text = dec.decode(await dir.read(name, 0, size)), cut = text.indexOf("\n"), json = text.slice(cut + 1);
	if (text.slice(0, cut) !== `bunix copy ${await hashOf(enc.encode(json))}`) return null;
	const x = JSON.parse(json) as CopyIndex;
	mustKnow("the copy in the folder", x.version, x.refuse);
	return x;
}

/** The states that a folder has, the newest one first. */
export async function copiesIn(dir: UserDir): Promise<CopyIndex[]> {
	const all: CopyIndex[] = [];
	let bad: unknown = null;
	for (const n of INDEX) {
		try {
			const x = await readIndex(dir, n);
			if (x) all.push(x);
		} catch (e) {
			// One index that cannot be read now does not hide the other one. A newer program is an error.
			if (errorName(e) === "UnsupportedDiskError") throw e;
			bad = e;
		}
	}
	if (!all.length && bad) throw bad;
	return all.sort((a, b) => b.seq - a.seq);
}

const filesOf = (x: CopyIndex): string[] => [x.ckpt.file, ...x.segments.flatMap((s) => s.pieces.map((p) => p.file))];
const bytesOf = (x: CopyIndex): number => x.ckpt.bytes + x.segments.reduce((n, s) => n + s.pieces.at(-1)!.to, 0);

/** Bytes of a segment in steps. Between two of them the guest can work. */
async function* steps(d: SegDisk, n: number, from: number, to: number, chain: Chain, pause: () => Promise<void>): AsyncGenerator<Uint8Array> {
	const { segs } = d.store;
	for (let at = from; at < to; at += STEP) {
		// Not one hold for all of it: the disk keeps few files open.
		const file = segs.hold(n), b = new Uint8Array(Math.min(STEP, to - at));
		try {
			if (readFully(await file, b, at) !== b.length) throw new CorruptDiskError(`${d.name}: segment ${n} is too short`);
		} finally {
			segs.release(n);
		}
		await chain.add(b);
		yield b;
		await pause();
	}
}

/** The bytes of one file of the copy, compared with its hash. */
async function* checked(dir: UserDir, file: string, bytes: number, hash: string): AsyncGenerator<Uint8Array> {
	if (await dir.size(file) !== bytes) throw damaged(`${file} is missing or not complete`);
	const chain = new Chain();
	for (let at = 0; at < bytes; at += STEP) {
		const n = Math.min(STEP, bytes - at), b = await dir.read(file, at, n);
		if (b.length !== n) throw damaged(`${file} is not complete`);
		await chain.add(b);
		yield b;
	}
	if (await chain.end() !== hash) throw damaged(file);
}

export interface UpdateOptions {
	about: unknown;
	/** Take the place of the copy of another disk. */
	replace?: boolean;
	pause?: () => Promise<void>;
	signal?: AbortSignal;
	onProgress?: (done: number, all: number) => void;
}

/** The segments of the state before whose files are all there. One file, another one each time, is read and compared. */
async function goodSegments(dir: UserDir, old: CopyIndex): Promise<Map<string, Segment>> {
	const good = new Map<string, Segment>(), all = old.segments.flatMap((s) => s.pieces), probe = all[old.seq % all.length];
	for (const s of old.segments) {
		try {
			for (const p of s.pieces) {
				if (p === probe) for await (const _ of checked(dir, p.file, p.to - p.from, p.hash));
				else if (await dir.size(p.file) !== p.to - p.from) throw damaged(p.file);
			}
			good.set(`${s.n} ${s.born}`, s);
		} catch (e) {
			// Without this segment the state is no copy. It is written again.
			if (errorName(e) !== "CorruptDiskError") throw e;
		}
	}
	return good;
}

/** Bring the copy up to date. An error leaves the copy as it was. */
export async function updateCopy(dir: UserDir, d: SegDisk, o: UpdateOptions): Promise<CopyReport> {
	const { pause = async () => {}, signal, onProgress = () => {} } = o, { id } = d.super, old = (await copiesIn(dir))[0];
	if (d.super.refuse) throw new Error(`${d.name}: a disk that needs another file cannot be copied without it`);
	if (old && old.disk.id !== id && !o.replace) throw new OtherCopyError(`the folder has the copy of the disk ${old.disk.id}`);
	const table: { n: number; born: number; used: number }[] = [];
	let ckpt = new Uint8Array(0);
	const f = await fix(d, () => {
		const { store: s, ckpt: k, files } = d.keeper;
		// A crash must not go back behind this checkpoint, or a segment could get other bytes at a place that is in the copy.
		d.keeper.secure();
		ckpt = new Uint8Array(k.size);
		if (readFully(files.ckpts[k.slot]!, ckpt, 0) !== k.size) throw new CorruptDiskError(`${d.name}: the checkpoint is too short`);
		for (let n = 0; n < s.segs.count; n++) if (s.segs.live[n] || n === s.log.seg || n === s.cold.seg) table.push({ n, born: s.segs.born[n]!, used: s.segs.used[n]! });
	});
	try {
		const { super: sup, line } = d.store, seq = (old?.seq ?? 0) + 1, mine = hex(crypto.getRandomValues(new Uint8Array(4)));
		const have = old && old.disk.id === id && old.disk.line === line ? await goodSegments(dir, old) : new Map<string, Segment>(), segments: Segment[] = [], work: { s: Segment; from: number; to: number }[] = [];
		for (const { n, born, used } of table) {
			const s: Segment = { n, born, pieces: [...have.get(`${n} ${born}`)?.pieces ?? []] };
			if ((s.pieces.at(-1)?.to ?? 0) > used) throw new Error(`${d.name}: segment ${n} is shorter than its copy`);
			segments.push(s);
			let from = s.pieces.at(-1)?.to ?? 0;
			if (from === used) continue;
			// Join small pieces at the end: a segment has few of them, and each byte is written a few times at most.
			for (let p; (p = s.pieces.at(-1)) && used - p.from >= 1.5 * (p.to - p.from); s.pieces.pop()) from = p.from;
			work.push({ s, from, to: used });
		}
		let done = 0, bytes = ckpt.length;
		for (const w of work) bytes += w.to - w.from;
		const all = bytes, put = async (name: string, pieces: AsyncIterable<Uint8Array>) => {
			await dir.write(name, (async function* () {
				for await (const b of pieces) {
					signal?.throwIfAborted();
					yield b;
					onProgress(done += b.length, all);
				}
			})());
		};
		for (const { s, from, to } of work) {
			const file = `seg-${s.n}-${s.born}-${from}-${seq}-${mine}.bin`, chain = new Chain();
			await put(file, steps(d, s.n, from, to, chain, pause));
			s.pieces.push({ file, from, to, hash: await chain.end() });
		}
		const file = `ckpt-${seq}-${mine}.bin`, one = async function* (b: Uint8Array) { yield b; };
		await put(file, one(ckpt));
		const next: CopyIndex = {
			seq, version: VERSION, refuse: 0, saved: Date.now(), about: o.about, ckpt: { file, bytes: ckpt.length, hash: await hashOf(ckpt) }, segments: segments.filter((s) => s.pieces.length),
			disk: { id, line, uid: sup.uid, size: sup.size, segment: sup.segment, identity: sup.identity, refuse: sup.refuse, point: f.point },
		};
		const json = JSON.stringify(next), index = enc.encode(`bunix copy ${await hashOf(enc.encode(json))}\n${json}`);
		if ((await copiesIn(dir)).some((x) => x.seq >= seq)) throw new Error("another program writes to the copy in the folder");
		await dir.write(INDEX[seq % 2]!, one(index));
		await clean(dir, seq).catch(() => {});
		return { bytes: bytes + index.length, files: work.length + 2, all: bytesOf(next), saved: next.saved };
	} finally {
		f.end();
	}
}

/** Remove files of updates before this one that no index names. The next update does what is left. */
async function clean(dir: UserDir, seq: number): Promise<void> {
	const keep = new Set((await copiesIn(dir)).flatMap(filesOf));
	for (const n of await dir.list()) {
		const m = OURS.exec(n.replace(/(\.\d+)?\.crswap$/, ""));
		if (m && Number(m[1]) < seq && !keep.has(n)) await dir.remove(n).catch(() => {});
	}
}

/** Read each file of a state. `use` gets the bytes. */
async function readState(dir: UserDir, x: CopyIndex, use: (what: "ckpt" | number, at: number, b: Uint8Array) => Promise<void>, onProgress?: (done: number, all: number) => void): Promise<void> {
	const all = bytesOf(x);
	let done = 0;
	const one = async (file: string, bytes: number, hash: string, what: "ckpt" | number, at: number) => {
		for await (const b of checked(dir, file, bytes, hash)) {
			await use(what, at, b);
			at += b.length;
			onProgress?.(done += b.length, all);
		}
	};
	await one(x.ckpt.file, x.ckpt.bytes, x.ckpt.hash, "ckpt", 0);
	for (const s of x.segments) {
		let end = 0;
		for (const p of s.pieces) {
			if (p.from !== end) throw damaged(`segment ${s.n} has a gap`);
			await one(p.file, p.to - p.from, p.hash, s.n, p.from);
			end = p.to;
		}
	}
}

/**
 * Make a disk from the newest good state of a folder, for a new machine. As
 * with stageImport() of home.ts, the disk is not the one of the machine
 * before switchDisk(). `index` says which state it is, and `older` that the
 * newest one of the folder was not good: the user must know that.
 */
export async function stageCopy(home: Home, r: DiskRef, dir: UserDir, onProgress?: (done: number, all: number) => void): Promise<Staged & { index: CopyIndex; older: boolean }> {
	const all = await copiesIn(dir);
	let bad: unknown = all.length ? null : damaged("there is no index");
	if (all.length) await home.top.open(CURRENT, true).then((f) => f.close(), (e) => { if (errorName(e) !== "DiskInUseError") throw e; });
	for (const [i, index] of all.entries()) {
		const id = newId();
		try {
			await fill(await home.dir(id, true), r, dir, index, onProgress);
			// All of its tables must be right too.
			(await SegDisk.open(await home.dir(id, false), { name: "the copy", machine: r.machine, knows: index.disk.refuse })).close();
			return { dir: id, size: index.disk.size, parent: index.disk.point, index, older: i > 0 };
		} catch (e) {
			await home.removeDir(id).catch(() => {});
			// A full browser and a newer program are no reason to take the older state.
			if (["QuotaExceededError", "UnsupportedDiskError"].includes(errorName(e))) throw e;
			bad ??= e;
		}
	}
	throw bad;
}

async function fill(be: Backend, r: DiskRef, dir: UserDir, x: CopyIndex, onProgress?: (done: number, all: number) => void): Promise<void> {
	const c = new Codec([8192, 8192]), files = new Map<string, Awaited<ReturnType<Backend["open"]>>>();
	const open = async (n: string) => {
		const have = files.get(n);
		if (have) return have;
		// One segment after the other: only the newest one is open.
		for (const [k, f] of files) {
			f.flush();
			f.close();
			files.delete(k);
		}
		const f = await be.open(n, true);
		files.set(n, f);
		return f;
	};
	try {
		await readState(dir, x, async (what, at, b) => writeFully(await open(what === "ckpt" ? CKPT[0] : segName(what)), b, at), onProgress);
		// The checkpoint names all segments, also those without data.
		const h = readCkptHead(c, c.buffers[0]!, await open(CKPT[0]), parseInt(x.disk.uid.slice(0, 8), 16) >>> 0, x.disk.uid);
		if (!h) throw damaged("the checkpoint");
		const have = new Set(await be.list());
		for (let n = 0; n < h.slots; n++) if (!have.has(segName(n))) await open(segName(n));
		(await open(CKPT[1])).truncate(0);
		await open(SUPER);
		await be.syncNames();
		writeSuper(c, c.buffers[1]!, files.get(SUPER)!, {
			seq: 0, refuse: x.disk.refuse, ignore: 0, id: newId(), machine: r.machine, staged: true, uid: x.disk.uid, size: x.disk.size, segment: x.disk.segment, complete: true,
			gen: 0, parent: x.disk.point, identity: x.disk.identity, created: Date.now(),
		});
	} finally {
		for (const f of files.values()) {
			f.flush();
			f.close();
		}
		be.end?.();
	}
}

// SPDX-License-Identifier: 0BSD
// A copy of a disk in a directory of the user, on any drive, that is kept up
// to date. The disk is a log: a segment only grows until the collector
// empties it. So an update writes the new parts of the segments and a
// checkpoint, and nothing of the rest.
//
//   seg-N-BORN-FROM-SEQ.bin   bytes FROM and up of segment N
//   ckpt-SEQ.bin              the checkpoint
//   index-a.json, index-b.json
//
// No file changes after it is written, except the two index files, and these
// are replaced in turn, as the last step of an update. An index names all
// files of one state with their hashes. A file goes only when neither index
// needs it. So at each moment the directory has a complete copy, also when
// the drive is unplugged during an update, or a cloud service has not sent
// all files yet: then the older index is the good one.

import { CorruptDiskError, errorName, readFully, writeFully, type Backend, type Home } from "./backend.ts";
import { readCkptHead } from "./ckpt.ts";
import { Codec } from "./codec.ts";
import type { SegDisk } from "./disk.ts";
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
	hash: number;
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
	ckpt: { file: string; bytes: number; hash: number };
	segments: Segment[];
}

export interface CopyReport {
	/** Bytes and files that this update wrote, and bytes of the complete copy. */
	bytes: number;
	files: number;
	all: number;
	saved: number;
}

const INDEX = ["index-a.json", "index-b.json"] as const, OURS = /^(seg-\d+-\d+-\d+-\d+|ckpt-\d+)\.bin$/;
const STEP = 1048576, SEED = 0x636f7079;

/** One hash for bytes that come in steps: the hash of a step is the seed of the next one. */
class Chain {
	#c = new Codec([STEP]);
	hash = SEED;
	add(b: Uint8Array): void {
		for (let at = 0; at < b.length; at += STEP) {
			const part = b.subarray(at, at + STEP);
			this.#c.u8.set(part, this.#c.buffers[0]!);
			this.hash = this.#c.hash(this.#c.buffers[0]!, part.length, this.hash);
		}
	}
}

const hashOf = (b: Uint8Array): number => {
	const c = new Chain();
	c.add(b);
	return c.hash;
};

const enc = new TextEncoder(), dec = new TextDecoder();
const damaged = (why: string) => new CorruptDiskError(`the copy in the folder is damaged: ${why}`);

async function readIndex(dir: UserDir, name: string): Promise<CopyIndex | null> {
	const size = await dir.size(name);
	if (!size) return null;
	const text = dec.decode(await dir.read(name, 0, size)), cut = text.indexOf("\n"), json = text.slice(cut + 1);
	if (text.slice(0, cut) !== `bunix copy ${hashOf(enc.encode(json))}`) return null;
	const x = JSON.parse(json) as CopyIndex;
	mustKnow("the copy in the folder", x.version, x.refuse);
	return x;
}

/** The states that a folder has, the newest one first. */
export async function copiesIn(dir: UserDir): Promise<CopyIndex[]> {
	const all: CopyIndex[] = [];
	for (const n of INDEX) {
		const x = await readIndex(dir, n);
		if (x) all.push(x);
	}
	return all.sort((a, b) => b.seq - a.seq);
}

const filesOf = (x: CopyIndex): string[] => [x.ckpt.file, ...x.segments.flatMap((s) => s.pieces.map((p) => p.file))];
const bytesOf = (x: CopyIndex): number => x.ckpt.bytes + x.segments.reduce((n, s) => n + s.pieces.at(-1)!.to, 0);

/** Bytes of a file of the disk in steps. Between two of them the guest can work. */
async function* steps(d: SegDisk, n: number, from: number, to: number, chain: Chain, pause: () => Promise<void>): AsyncGenerator<Uint8Array> {
	const { segs } = d.store;
	for (let at = from; at < to; at += STEP) {
		// Not one hold for all of it: the disk keeps few files open.
		const file = await segs.hold(n), b = new Uint8Array(Math.min(STEP, to - at));
		try {
			if (file.read(b, { at }) !== b.length) throw new CorruptDiskError(`${d.name}: segment ${n} is too short`);
		} finally {
			segs.release(n);
		}
		chain.add(b);
		yield b;
		await pause();
	}
}

export interface UpdateOptions {
	about: unknown;
	pause?: () => Promise<void>;
	signal?: AbortSignal;
	onProgress?: (done: number, all: number) => void;
}

/** Bring the copy up to date. An error leaves the copy as it was. */
export async function updateCopy(dir: UserDir, d: SegDisk, o: UpdateOptions): Promise<CopyReport> {
	const { pause = async () => {}, signal, onProgress = () => {} } = o, had = await copiesIn(dir), old = had[0];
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
		const { super: sup, line } = d.store, seq = (old?.seq ?? 0) + 1, same = old?.disk.id === sup.id && old.disk.line === line;
		const have = new Map(same ? old.segments.map((s) => [`${s.n} ${s.born}`, s]) : []), segments: Segment[] = [], work: { s: Segment; from: number; to: number }[] = [];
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
			const file = `seg-${s.n}-${s.born}-${from}-${seq}.bin`, chain = new Chain();
			await put(file, steps(d, s.n, from, to, chain, pause));
			s.pieces.push({ file, from, to, hash: chain.hash });
		}
		const file = `ckpt-${seq}.bin`, one = async function* (b: Uint8Array) { yield b; };
		await put(file, one(ckpt));
		const next: CopyIndex = {
			seq, version: VERSION, refuse: 0, saved: Date.now(), about: o.about, ckpt: { file, bytes: ckpt.length, hash: hashOf(ckpt) }, segments: segments.filter((s) => s.pieces.length),
			disk: { id: sup.id, line, uid: sup.uid, size: sup.size, segment: sup.segment, identity: sup.identity, refuse: sup.refuse, point: f.point },
		};
		const json = JSON.stringify(next), index = enc.encode(`bunix copy ${hashOf(enc.encode(json))}\n${json}`);
		await dir.write(INDEX[seq % 2]!, one(index));
		// The index that was not replaced can still be needed.
		const keep = new Set([...filesOf(next), ...(old ? filesOf(old) : [])]);
		for (const n of await dir.list()) if (OURS.test(n) && !keep.has(n)) await dir.remove(n).catch(() => {});
		return { bytes: bytes + index.length, files: work.length + 2, all: bytesOf(next), saved: next.saved };
	} finally {
		f.end();
	}
}

/** Read each file of a state and compare it with its hash. `use` gets the bytes. */
async function readState(dir: UserDir, x: CopyIndex, use: (what: "ckpt" | number, at: number, b: Uint8Array) => void | Promise<void>, onProgress?: (done: number, all: number) => void): Promise<void> {
	const all = bytesOf(x);
	let done = 0;
	const one = async (file: string, bytes: number, hash: number, what: "ckpt" | number, to: number) => {
		if (await dir.size(file) !== bytes) throw damaged(`${file} is missing or not complete`);
		const chain = new Chain();
		for (let at = 0; at < bytes; at += STEP) {
			const b = await dir.read(file, at, Math.min(STEP, bytes - at));
			chain.add(b);
			await use(what, to + at, b);
			onProgress?.(done += b.length, all);
		}
		if (chain.hash !== hash) throw damaged(file);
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
 * before switchDisk().
 */
export async function stageCopy(home: Home, r: DiskRef, dir: UserDir, onProgress?: (done: number, all: number) => void): Promise<Staged & { index: CopyIndex }> {
	const all = await copiesIn(dir);
	let bad: unknown = damaged("there is no index");
	await home.top.open(CURRENT, true).then((f) => f.close());
	for (const index of all) {
		const id = newId();
		try {
			await fill(await home.dir(id, true), r, dir, index, onProgress);
			return { dir: id, size: index.disk.size, parent: index.disk.point, index };
		} catch (e) {
			await home.removeDir(id).catch(() => {});
			// Only a damaged state is a reason to take the older one.
			if (errorName(e) !== "CorruptDiskError") throw e;
			bad = e;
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

// SPDX-License-Identifier: 0BSD
// A copy of a disk in a directory of the user, on any drive, that is kept up
// to date. The disk is a log: a segment only grows until the collector
// empties it. So an update writes the new parts of the segments and a
// checkpoint, and nothing of the rest.
//
//   seg-MARK-N-BORN-FROM-SEQ-RANDOM.bin   bytes FROM and up of segment N
//   ckpt-MARK-SEQ-RANDOM.bin              the checkpoint
//   index-a.json, index-b.json            two states
//
// No file changes after it is written, except the two index files. An index
// names all files of one state with their hashes, and it is the last file of
// an update. The rules:
//
//   1. An update is done only when each file of the new state, also those
//      that were there before, was read from the folder and has its hash.
//   2. The newest state that is whole is not replaced: the new index takes
//      the other place. So the folder has a whole state at each moment, also
//      when the drive is unplugged during an update.
//   3. The browser does not tell when a file is on the medium, and a drive
//      that is pulled out can lose the newest files. So an update that comes
//      soon after another one replaces that one, and not the older state.
//   4. An index that this program did not write is an error, and only files
//      with the mark of the disk in their names are deleted.
//   5. One disk has the folder, and one writer at a time. Another disk is an
//      error with its id, and a yes of the user is for this id only.
//
// A cloud service that sends the files in another order can break rule 2 on
// the other PC. This is for drives, not for such services.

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
	/** When the file changed last (ms since the epoch). Without it, each file is read at each update. */
	time?(name: string): Promise<number | null>;
}

/** Files that were read and compared in this visit, and their times then. Forget all of it after an error: the drive can have been away. */
export type Known = Map<string, number>;

interface Piece {
	file: string;
	from: number;
	to: number;
	/** SHA-256 (Chain). */
	hash: string;
}
type Part = Pick<Piece, "file" | "hash"> & { bytes: number };

interface Segment {
	n: number;
	born: number;
	pieces: Piece[];
}

export interface CopyIndex {
	seq: number;
	version: number;
	refuse: number;
	/** The moment whose content this is, in ms since the epoch. */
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
	/** The state of another disk is still there (UpdateOptions.leave). */
	left: boolean;
}

/** The folder has the copy of another disk. It is replaced only if the user says so, and `disk` says which one. */
export class OtherCopyError extends Error {
	override name = "OtherCopyError";
	readonly disk: string;
	constructor(message: string, disk: string) {
		super(message);
		this.disk = disk;
	}
}

/** The folder has a file with the name of an index that this program did not write. */
export class ForeignFileError extends Error {
	override name = "ForeignFileError";
}

const INDEX = ["index-a.json", "index-b.json", "index-c.json"] as const, OURS = /^(?:seg-([0-9a-f]{16})-\d+-\d+-\d+|ckpt-([0-9a-f]{16}))-(\d+)-[0-9a-f]{8}\.bin$/, FIRST = "bunix copy ";
/** A drive has the files of an update after this time (ms). */
const SETTLED = 60_000;
/** Bytes of an index: enough for the files of a disk of 1 TB. */
const INDEX_MOST = 64 << 20;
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

/** One of the two index files. `index` null: there is none, or it was cut or lost its content. */
interface Slot {
	name: string;
	raw: Uint8Array | null;
	index: CopyIndex | null;
}

const count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isPart = (x: Part): boolean => typeof x?.file === "string" && OURS.test(x.file) && typeof x.hash === "string" && count(x.bytes);

/** An index can come from anybody: only what has the right form is used. */
function isIndex(x: CopyIndex): boolean {
	const d = x?.disk;
	return count(x?.seq) && count(x.saved) && typeof d === "object" && d !== null && [d.id, d.uid, d.identity, d.point?.id].every((t) => typeof t === "string") && [d.line, d.size, d.segment, d.refuse, d.point.gen].every(count)
		&& isPart(x.ckpt) && Array.isArray(x.segments) && x.segments.every((s) => count(s?.n) && count(s.born) && Array.isArray(s.pieces) && s.pieces.length > 0
			&& s.pieces.every((p, i) => count(p?.from) && count(p.to) && p.to > p.from && p.from === (s.pieces[i - 1]?.to ?? 0) && isPart(partOf(p))));
}

async function readSlot(dir: UserDir, name: string): Promise<Slot> {
	const size = await dir.size(name);
	if (size !== null && size > INDEX_MOST) throw new ForeignFileError(`${name} in the folder is too large for an index`);
	const raw = size === null ? null : await dir.read(name, 0, size);
	if (!raw?.some((b) => b)) return { name, raw, index: null };
	const text = dec.decode(raw), cut = text.indexOf("\n"), json = text.slice(cut + 1);
	if (!text.startsWith(FIRST)) throw new ForeignFileError(`${name} in the folder is not from this program`);
	if (text.slice(0, cut) !== `${FIRST}${await hashOf(enc.encode(json))}`) return { name, raw, index: null };
	const x = JSON.parse(json) as CopyIndex;
	mustKnow("the copy in the folder", x.version, x.refuse);
	if (!isIndex(x)) throw new ForeignFileError(`${name} in the folder has a form that this program does not know`);
	return { name, raw, index: x };
}

/** The states that a folder has, the newest one first. */
export async function copiesIn(dir: UserDir): Promise<CopyIndex[]> {
	const all: CopyIndex[] = [];
	let bad: unknown = null;
	for (const n of INDEX) {
		try {
			const { index } = await readSlot(dir, n);
			if (index) all.push(index);
		} catch (e) {
			// One index that cannot be read now does not hide the other one. A newer program is an error.
			if (errorName(e) === "UnsupportedDiskError") throw e;
			bad = e;
		}
	}
	if (!all.length && bad) throw bad;
	return all.sort((a, b) => b.seq - a.seq);
}

const partOf = (p: Piece): Part => ({ file: p.file, hash: p.hash, bytes: p.to - p.from });
const partsOf = (x: CopyIndex): Part[] => [x.ckpt, ...x.segments.flatMap((s) => s.pieces.map(partOf))];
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
	/** Take the place of the copy of the disk with this id. */
	replace?: string;
	/** Leave the state of that disk there for now, because the drive can still lose the new one. The next update that comes some time later, with the same `replace`, removes it. */
	leave?: boolean;
	known?: Known;
	pause?: () => Promise<void>;
	signal?: AbortSignal;
	onProgress?: (done: number, all: number) => void;
}

/** Bring the copy up to date. An error leaves the newest whole state as it was. */
export async function updateCopy(dir: UserDir, d: SegDisk, o: UpdateOptions): Promise<CopyReport> {
	const { pause = async () => {}, signal, onProgress = () => {}, known } = o, { id } = d.super, mark = await markOf(id);
	if (d.super.refuse) throw new Error(`${d.name}: a disk that needs another file cannot be copied without it`);
	const slots = await Promise.all(INDEX.map((n) => readSlot(dir, n))), states = slots.filter((s): s is Slot & { index: CopyIndex } => !!s.index).sort((a, b) => b.index.seq - a.index.seq);
	const mine = states.find((s) => s.index.disk.id === id)?.index, others = states.map((s) => s.index).filter((x) => x.disk.id !== id);
	// A drive that lost power can leave an index of zeros. Where nothing else is from this disk, such a file is not from it either.
	if (!states.length && slots.some((s) => s.raw && !s.raw.some((b) => b)) && !(await dir.list()).some((n) => n.includes(mark))) throw new ForeignFileError("an index in the folder is empty, and nothing there is from this disk");
	for (const x of others) if (x.disk.id !== o.replace) throw new OtherCopyError(`the folder has the copy of the disk ${x.disk.id}`, x.disk.id);

	const table: { n: number; born: number; used: number }[] = [];
	let ckpt = new Uint8Array(0), saved = 0;
	const f = await fix(d, () => {
		const { store: s, ckpt: k, files } = d.keeper;
		// A crash must not go back behind this checkpoint, or a segment could get other bytes at a place that is in the copy.
		d.keeper.secure();
		saved = Date.now();
		ckpt = new Uint8Array(k.size);
		if (readFully(files.ckpts[k.slot]!, ckpt, 0) !== k.size) throw new CorruptDiskError(`${d.name}: the checkpoint is too short`);
		for (let n = 0; n < s.segs.count; n++) if (s.segs.live[n] || n === s.log.seg || n === s.cold.seg) table.push({ n, born: s.segs.born[n]!, used: s.segs.used[n]! });
	});
	const made: string[] = [], good = new Set<string>();
	let last = false;
	/** Whether the folder has this file with the right content. `again`: read it, whatever is known. */
	const isGood = async (p: Part, again = false): Promise<boolean> => {
		const key = `${p.file} ${p.bytes} ${p.hash}`;
		if (good.has(key)) return true;
		const time = await dir.time?.(p.file) ?? null;
		if (again || time === null || known?.get(p.file) !== time || await dir.size(p.file) !== p.bytes) {
			try {
				for await (const _ of checked(dir, p.file, p.bytes, p.hash)) {
					signal?.throwIfAborted();
					await pause();
				}
			} catch (e) {
				if (errorName(e) !== "CorruptDiskError") throw e;
				return false;
			}
			if (time !== null) known?.set(p.file, time);
		}
		good.add(key);
		return true;
	}, isWhole = async (x: CopyIndex): Promise<boolean> => {
		// What only this state has is read again if the other state can go: then this is the only good one.
		const others = new Set(states.filter((s) => s.index !== x).flatMap((s) => partsOf(s.index).map((p) => p.file)));
		let ok = true;
		for (const p of partsOf(x)) ok = await isGood(p, states.length > 1 && !others.has(p.file)) && ok;
		return ok;
	}, before = onWay.get(dir), me = { seq: 0, at: "" };
	try {
		const { super: sup, line } = d.store, seq = Math.max(states[0]?.index.seq ?? 0, before?.seq ?? 0) + 1, tail = `${seq}-${hex(crypto.getRandomValues(new Uint8Array(4)))}.bin`;
		// The state that stays until the new one is proven.
		let stays: Slot | null = null, newest: Slot | null = null;
		for (const s of states) {
			if (stays && !await isNew(dir, stays)) break;
			if (await isWhole(s.index)) {
				newest ??= s;
				stays = s;
			}
		}
		const have = new Map((mine?.disk.line === line ? mine.segments : []).filter((s) => s.pieces.every((p) => good.has(`${p.file} ${p.to - p.from} ${p.hash}`))).map((s) => [`${s.n} ${s.born}`, s]));
		const segments: Segment[] = [], work: { s: Segment; from: number; to: number }[] = [];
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
			made.push(name);
			await dir.write(name, (async function* () {
				for await (const b of pieces) {
					signal?.throwIfAborted();
					yield b;
					onProgress(done += b.length, all);
				}
			})());
		};
		for (const { s, from, to } of work) {
			const file = `seg-${mark}-${s.n}-${s.born}-${from}-${tail}`, chain = new Chain();
			await put(file, steps(d, s.n, from, to, chain, pause));
			s.pieces.push({ file, from, to, hash: await chain.end() });
		}
		const file = `ckpt-${mark}-${tail}`;
		await put(file, one(ckpt));
		const next: CopyIndex = {
			seq, version: VERSION, refuse: 0, saved, about: o.about, ckpt: { file, bytes: ckpt.length, hash: await hashOf(ckpt) }, segments: segments.filter((s) => s.pieces.length),
			disk: { id, line, uid: sup.uid, size: sup.size, segment: sup.segment, identity: sup.identity, refuse: sup.refuse, point: f.point },
		};
		for (const p of partsOf(next)) if (!await isGood(p)) throw damaged(`${p.file} did not come to the drive`);
		const json = JSON.stringify(next), index = enc.encode(`${FIRST}${await hashOf(enc.encode(json))}\n${json}`);
		for (const s of slots) if (!same(s.raw, (await readSlot(dir, s.name)).raw)) throw new Error("another program writes to the copy in the folder");
		// While the settled fallback is another disk, keep the replacement disk's latest whole state too.
		const recent = stays?.index?.disk.id !== id && newest?.index?.disk.id === id ? newest : null;
		const free = slots.filter((s) => s !== stays && s !== recent && s.name !== before?.at);
		const used = free.filter((s) => s.index).sort((a, b) => a.index!.seq - b.index!.seq);
		const at = used[0] ?? free[0];
		if (!at) throw new Error("another update of the copy is on its way");
		signal?.throwIfAborted();
		onWay.set(dir, Object.assign(me, { seq, at: at.name }));
		last = true;
		await dir.write(at.name, one(index));
		if (!same(index, (await readSlot(dir, at.name)).raw)) throw damaged(`${at.name} did not come to the drive`);
		const other = !!stays?.index && stays.index.disk.id !== id;
		if (other && !o.leave) await dir.remove(stays!.name).catch(() => {});
		// When two slots suffice again, retire only an unchanged, verified index.
		if (!recent && stays && !before) for (const s of slots) {
			if (!s.index || s === stays || s === at) continue;
			signal?.throwIfAborted();
			if (same(s.raw, (await readSlot(dir, s.name)).raw)) await dir.remove(s.name);
		}
		await clean(dir, mark, seq).catch(() => {});
		for (const x of others) await clean(dir, await markOf(x.disk.id), Infinity).catch(() => {});
		return { bytes: bytes + index.length, files: work.length + 2, all: bytesOf(next), saved, left: other && !!o.leave };
	} catch (e) {
		known?.clear();
		// Before the index, nobody can need the new files. A drive that is away keeps them, and the next update removes them.
		if (!last) for (const n of made) await dir.remove(n).catch(() => {});
		throw e;
	} finally {
		f.end();
		if (onWay.get(dir) === me) onWay.delete(dir);
	}
}

/** The last step of an update can be cancelled and still happen. A later one takes the other place and a higher number, so it stays the newest. */
const onWay = new WeakMap<UserDir, { seq: number; at: string }>();
const one = async function* (b: Uint8Array) { yield b; };
const same = (a: Uint8Array | null, b: Uint8Array | null): boolean => a === b || !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
/** In the names of the files of a disk. */
const markOf = async (id: string): Promise<string> => (await hashOf(enc.encode(id))).slice(0, 16);

/** The drive can still lose this state if it is pulled out now. */
async function isNew(dir: UserDir, s: Slot): Promise<boolean> {
	if (!dir.time) return false;
	const time = await dir.time(s.name);
	return time === null || Math.abs(Date.now() - time) < SETTLED;
}

/** Remove the files with this mark, of updates before `seq`, that no state names. Later ones can be the work of another writer. */
async function clean(dir: UserDir, mark: string, seq: number): Promise<void> {
	// The states after the list: what a new one names is not in the list, or it is named.
	const list = await dir.list(), slots = await Promise.all(INDEX.map((n) => readSlot(dir, n)));
	// Nobody knows what an index names that cannot be read.
	if (slots.some((s) => s.raw && !s.index)) return;
	const names = new Set(slots.flatMap((s) => (s.index ? partsOf(s.index).map((p) => p.file) : [])));
	for (const n of list) {
		const file = n.replace(/(\.\d+)?\.crswap$/, ""), m = OURS.exec(file);
		if (m && (m[1] ?? m[2]) === mark && Number(m[3]) < seq && !names.has(file)) await dir.remove(n).catch(() => {});
	}
}

/** Read each file of a state. `use` gets the bytes. */
async function readState(dir: UserDir, x: CopyIndex, use: (what: "ckpt" | number, at: number, b: Uint8Array) => Promise<void>, onProgress?: (done: number, all: number) => void): Promise<void> {
	const all = bytesOf(x);
	let done = 0;
	const file = async (name: string, bytes: number, hash: string, what: "ckpt" | number, at: number) => {
		for await (const b of checked(dir, name, bytes, hash)) {
			await use(what, at, b);
			at += b.length;
			onProgress?.(done += b.length, all);
		}
	};
	await file(x.ckpt.file, x.ckpt.bytes, x.ckpt.hash, "ckpt", 0);
	for (const s of x.segments) {
		let end = 0;
		for (const p of s.pieces) {
			if (p.from !== end) throw damaged(`segment ${s.n} has a gap`);
			await file(p.file, p.to - p.from, p.hash, s.n, p.from);
			end = p.to;
		}
	}
}

/**
 * Make a disk from the newest good state of a folder, for a new machine. As
 * with stageImport() of home.ts, the disk is not the one of the machine
 * before switchDisk(). `index` says which state it is, and `older` that the
 * newest one of the folder was not good: the user must know that. `lost`: one
 * index cannot be read, so nobody knows if it was a newer state.
 */
export async function stageCopy(home: Home, r: DiskRef, dir: UserDir, onProgress?: (done: number, all: number) => void): Promise<Staged & { index: CopyIndex; older: boolean; lost: boolean }> {
	const all = await copiesIn(dir), lost = (await Promise.all(INDEX.map((n) => readSlot(dir, n).then((s) => !!s.raw && !s.index, () => true)))).some(Boolean);
	let bad: unknown = all.length ? null : damaged("there is no index");
	if (all.length) await home.top.open(CURRENT, true).then((f) => f.close(), (e) => { if (errorName(e) !== "DiskInUseError") throw e; });
	for (const [i, index] of all.entries()) {
		const id = newId();
		try {
			await fill(await home.dir(id, true), r, dir, index, onProgress);
			// All of its tables must be right too.
			(await SegDisk.open(await home.dir(id, false), { name: "the copy", machine: r.machine, knows: index.disk.refuse })).close();
			return { dir: id, size: index.disk.size, parent: index.disk.point, index, older: i > 0, lost };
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

// SPDX-License-Identifier: 0BSD
// Chunks of one read-only image in two files: `chunks` (the data, in the
// order of arrival, so that the file grows only at its end) and `index`.
//
// Nothing here depends on the order in which the system writes the files:
// * An index entry carries a hash of the chunk's bytes and a check word over
//   the entry, the chunk number and the store's epoch.
// * The first use of a chunk in a session reads all of it and compares the
//   hash. A torn, lost or old chunk fails there and is fetched again.
// So the store needs no flush, and a crash at any point is safe.
//
// index: a head slot of 4 KiB at 0 and at 4096 (JSON and its hash), then
// one entry of 24 bytes for each chunk:
//   0 u32 slot + 1 (0: no chunk)   4 u32 length
//   8 u64 XXH64 of the bytes      16 u64 check word

import { CodedError, faultOf } from "./codes.ts";
import type { Codec } from "./codec.ts";
import { RAW_BYTES } from "./codec.ts";
import { openWait, readFull, writeFull, type FileDir, type SyncFile } from "./files.ts";

export const CHUNK = RAW_BYTES;
const SLOT = 4096;
const ENTRIES = 2 * SLOT;
const ENTRY = 24;
const MAGIC = "BXCHUNK2";
const LAYOUT = `${CHUNK}/${ENTRY}`;
/** A full drive is asked again after this time. */
const FULL_MS = 60_000;
const imageSize = (n: number): boolean => Number.isSafeInteger(n) && n > 0;

/** What the chunks belong to. Another identity empties the store. */
export interface ImageId {
	sha256: string;
	size: number;
}

interface Head extends ImageId {
	seq: number;
	epoch: string;
	/** The bytes of a chunk and of an entry of the index. A store with another layout is made new. */
	layout: string;
	/** All chunks were compared with their hashes, and they are durable. */
	complete?: boolean;
	/** The names of the data and index files also survived the directory sync. */
	names?: boolean;
	/** The list of the publisher that all chunks were compared with (ChunkStore.by). */
	by?: string;
}

const enc = new TextEncoder(), dec = new TextDecoder();

export class ChunkStore {
	readonly codec: Codec;
	#data: SyncFile;
	#index: SyncFile;
	#head: Head | null = null;
	/** A completion record at or before this sequence cannot certify a repair. */
	#revoked = 0;
	/** Chunk -> slot + 1 (0: not here). */
	#slot = new Uint32Array(0);
	#hash = new BigUint64Array(0);
	/** Chunks whose hash was compared in this session. */
	#ok = new Uint8Array(0);
	#free: number[] = [];
	/** The places of chunks that failed their hash. */
	#was = new Map<number, number>();
	#next = 0;
	count = 0;
	/** Chunks that failed the hash in this session. */
	bad = 0;
	#dirty = false;
	/** performance.now() until which the drive counts as full. */
	#full = 0;
	/** The drive did not take the last chunk or the last change of the head. */
	noRoom = false;
	/** Chunks that are in #ok. */
	#sure = 0;

	/** The right to write. Without it another worker writes, and this one only reads what is there. */
	#owner: SyncFile | null = null;
	/** Shows a later writer that this store is in use. */
	#reads: SyncFile | null = null;

	#dir: FileDir;
	#closed = false;
	#names: boolean;
	#sync?: Promise<void>;

	private constructor(dir: FileDir, codec: Codec, data: SyncFile, index: SyncFile) {
		this.#dir = dir;
		this.#names = !dir.syncNames;
		this.codec = codec;
		this.#data = data;
		this.#index = index;
	}

	/** The first machine writes. Others can read the same image while the writer fills it. */
	static async open(dir: FileDir, codec: Codec, { id, waitMs = 300, by = "" }: { id?: ImageId; waitMs?: number; by?: string } = {}): Promise<ChunkStore> {
		const index = await dir.open("index", true, true);
		let data: SyncFile | undefined;
		try {
			data = await dir.open("chunks", true, true);
			const s = new ChunkStore(dir, codec, data, index);
			s.by = by;
			await s.#join(id, waitMs);
			return s;
		} catch (e) {
			data?.close();
			index.close();
			throw e;
		}
	}

	/** This worker can add chunks. */
	get writes(): boolean {
		return this.#owner !== null;
	}

	/** No matching disk image was available when this machine opened. */
	get detached(): boolean {
		return !this.#closed && !this.#owner && !this.#reads;
	}

	/** Take over a free store, or join a writer that now has the requested image. */
	claim(): Promise<boolean> {
		return this.#closed || this.#owner || !this.id ? Promise.resolve(false) : this.#join(this.id, -1);
	}

	async #join(id: ImageId | undefined, waitMs: number): Promise<boolean> {
		const busy = (e: unknown) => {
			if ((e as Error)?.name !== "DiskInUseError") throw e;
			return null;
		};
		const before = this.#head, owner = await openWait(this.#dir, "owner", waitMs).catch(busy);
		let guard: SyncFile | null = null, alone = false;
		try {
			if (this.#closed || this.#owner || !owner && this.#reads) return false;
			if (!this.#reads) {
				if (owner) guard = await this.#dir.open("readers", true).catch(busy);
				alone = !!guard;
				guard ??= await openWait(this.#dir, "readers", undefined, true);
			}
			if (this.#closed || this.#owner || this.#head !== before) return false;
			const head = this.#readHead();
			if (id && (head?.sha256 !== id.sha256 || head.size !== id.size)) {
				if (!alone) {
					// An empty local view must leave the writer free to initialize the disk.
					if (!before) this.#reset(id);
					return false;
				}
				this.#reset(id, true, head?.seq ?? 0);
			} else this.#load(head);
			this.#owner = owner;
			if (owner) {
				this.#reads?.close();
				this.#reads = null;
			} else if (head) {
				this.#reads = guard;
				guard = null;
			}
			return !!owner;
		} finally {
			guard?.close();
			if (this.#owner !== owner) owner?.close();
		}
	}

	/** The image that the chunks belong to, or null for an empty store. */
	get id(): ImageId | null {
		return this.#head;
	}

	get chunks(): number {
		return this.#slot.length;
	}

	/**
	 * The whole image is here, for sure. An entry of the index alone proves
	 * nothing: after a power cut the chunk itself can be missing. So the head
	 * says it, after all chunks were compared or written, and were flushed.
	 */
	get complete(): boolean {
		return this.chunks > 0 && this.count === this.chunks && this.#head!.complete === true && this.#head!.seq > this.#revoked && (!this.#dir.syncNames || this.#head!.names === true) && (this.trusted || !this.#owner && this.#sure === this.chunks);
	}

	/** Names the list of hashes that the publisher gives for the image, or "" without one. */
	by = "";

	/** All chunks here were compared with that list before they came. Else each one needs that before its first use (check). */
	get trusted(): boolean {
		return !this.by || this.#head?.by === this.by;
	}

	/** Bytes in the data file. */
	get bytes(): number {
		return this.#next * CHUNK;
	}

	#readHead(): Head | null {
		let best: Head | null = null;
		const buf = new Uint8Array(SLOT);
		for (const at of [0, SLOT]) {
			if (!readFull(this.#index, buf, at)) continue;
			const h = this.#decodeHead(buf);
			if (h && (!best || h.seq > best.seq)) best = h;
		}
		return best;
	}

	#load(best = this.#readHead()): void {
		this.#head = best;
		if (!best) return;
		const n = Math.ceil(best.size / CHUNK);
		this.#alloc(n);
		const all = new Uint8Array(n * ENTRY);
		const have = Math.min(all.length, Math.max(0, this.#index.getSize() - ENTRIES));
		if (have) readFull(this.#index, all.subarray(0, have), ENTRIES);
		const used = new Set<number>(), size = this.#data.getSize();
		let short = false;
		for (let c = 0; c < n; c++) {
			if (!this.#take(c, all.subarray(c * ENTRY, (c + 1) * ENTRY))) continue;
			// Two entries with one slot: at most one passes the hash later, so
			// keep both, and never give the slot to a third chunk.
			const slot = this.#slot[c]! - 1;
			used.add(slot);
			short ||= slot * CHUNK + this.length(c) > size;
		}
		for (let s = 0; s < this.#next; s++) if (!used.has(s)) this.#free.push(s);
		// A missing entry or a short extent needs a new durable completion record.
		if (short || this.count !== n) this.#revoked = Math.max(this.#revoked, best.seq);
		this.#names = !this.#dir.syncNames || !short && best.names === true;
	}

	/** Use entry `e` of the index for chunk `c`, if it is one of this fill of the store. */
	#take(c: number, e: Uint8Array): boolean {
		const dv = new DataView(e.buffer, e.byteOffset, ENTRY), slot = dv.getUint32(0, true);
		if (!slot || dv.getUint32(4, true) !== this.length(c) || dv.getBigUint64(16, true) !== this.#check(c, e.subarray(0, 16))) return false;
		this.#slot[c] = slot;
		this.#hash[c] = dv.getBigUint64(8, true);
		this.count++;
		this.#next = Math.max(this.#next, slot);
		return true;
	}

	/** A store that only reads: the machine that writes can have brought chunk `c` since the last look. */
	refresh(c: number): boolean {
		const e = new Uint8Array(ENTRY);
		return !!this.#reads && !this.#slot[c] && c < this.chunks && readFull(this.#index, e, ENTRIES + c * ENTRY) && this.#take(c, e);
	}

	#alloc(n: number): void {
		this.#slot = new Uint32Array(n);
		this.#hash = new BigUint64Array(n);
		this.#ok = new Uint8Array(n);
		this.#free = [];
		this.#was.clear();
		this.#next = 0;
		this.count = 0;
		this.#full = 0;
		this.#sure = 0;
	}

	#decodeHead(buf: Uint8Array): Head | null {
		if (dec.decode(buf.subarray(0, 8)) !== MAGIC) return null;
		const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
		const len = dv.getUint32(8, true);
		if (len > SLOT - 24) return null;
		if (this.codec.hash(buf.subarray(24, 24 + len)) !== dv.getBigUint64(16, true)) return null;
		const h = JSON.parse(dec.decode(buf.subarray(24, 24 + len))) as Head;
		return imageSize(h.size) && Number.isSafeInteger(h.seq) && h.layout === LAYOUT ? h : null;
	}

	/** The seed ties an entry to its chunk number and to this fill of the store. */
	#check(c: number, entry: Uint8Array): bigint {
		return this.codec.hash(entry, this.codec.hash(enc.encode(`${this.#head!.epoch} ${c}`)));
	}

	/** Empty the store and give it to image `id`. The files stay. Without the right to write, the store is empty only here. */
	async reset(id: ImageId): Promise<void> {
		if (this.#closed) throw new CodedError("state", "the image is closed");
		if (!this.#owner) {
			this.#reset(id);
			this.#reads?.close();
			this.#reads = null;
			return;
		}
		const alone = await this.#dir.open("readers", true).catch((e: unknown) => {
			if ((e as Error)?.name === "DiskInUseError") throw new CodedError("disk-in-use", "another machine reads this image");
			throw e;
		});
		try {
			if (this.#closed) throw new CodedError("state", "the image is closed");
			this.#reset(id);
		} finally {
			alone.close();
		}
	}

	#reset(id: ImageId, write = this.writes, seq = this.#head?.seq ?? 0): void {
		if (!imageSize(id.size)) throw new CodedError("content-damaged", `invalid image length ${id.size}`);
		const epoch = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
		const head: Head = { sha256: id.sha256, size: id.size, seq, epoch, layout: LAYOUT, by: this.by };
		this.#alloc(Math.ceil(id.size / CHUNK));
		if (!write) return void (this.#head = head);
		// Old entries fail their check word under the new epoch.
		this.#writeHead(head);
		this.#data.truncate(0);
	}

	/** The length of chunk `c` (the last one can be short). */
	length(c: number): number {
		return Math.min(CHUNK, this.#head!.size - c * CHUNK);
	}

	/** Whether chunk `c` is in the store. It can still fail its hash. */
	has(c: number): boolean {
		return this.#slot[c] !== 0;
	}

	/** Whether chunk `c` is in the store and passed its hash in this session. */
	ready(c: number): boolean {
		return this.#ok[c] === 1;
	}

	/**
	 * Read all of chunk `c` into codec.raw and compare its hash. False if it
	 * is not here or not correct; then the store has forgotten it. In a store
	 * that is not trusted, it is ready() only after confirm().
	 */
	load(c: number): boolean {
		const slot = this.#slot[c]!;
		if (!slot) return false;
		const len = this.length(c), buf = this.codec.raw.subarray(0, len);
		if (readFull(this.#data, buf, (slot - 1) * CHUNK) && this.codec.hashRaw(len, 0n) === this.#hash[c]) {
			// A reader can see entries written after the writer stopped using this list.
			if (this.trusted && (this.writes || !this.by)) this.confirm(c);
			return true;
		}
		this.forget(c);
		return false;
	}

	/** The bytes of chunk `c` were compared with all that is known of them. It is ready() from now on. */
	confirm(c: number): void {
		if (!this.#ok[c]) this.#sure++;
		this.#ok[c] = 1;
	}

	/** Chunk `c` has wrong bytes: it is not here any more. */
	forget(c: number): void {
		const slot = this.#slot[c]!;
		if (!slot) return;
		this.bad++;
		this.#slot[c] = 0;
		if (this.#ok[c]) this.#sure--;
		this.#ok[c] = 0;
		if (this.#head!.complete) {
			this.#revoked = this.#head!.seq;
			if (this.#owner) this.#say({ complete: false });
		}
		this.count--;
		// Only the same chunk uses this place again: a machine that reads the store can still know it by it.
		if (!this.#slot.includes(slot)) this.#was.set(c, slot - 1);
	}

	/** Read from a checked chunk. A short slot needs a fresh copy. */
	read(c: number, at: number, view: Uint8Array): boolean {
		if (readFull(this.#data, view, (this.#slot[c]! - 1) * CHUNK + at)) return true;
		this.forget(c);
		return false;
	}

	/**
	 * Keep chunk `c`, whose bytes are in codec.raw. False if the disk has no
	 * room: the chunk then stays out, and the machine goes on without it.
	 */
	store(c: number): boolean {
		if (this.#slot[c]) return true;
		if (!this.#owner || performance.now() < this.#full) return false;
		// A new reader can see the replacement as soon as we write it.
		if (this.#head!.complete && !this.#say({ complete: false, names: this.#names })) return false;
		// Nobody has compared this chunk with the list that the others were compared with.
		if (!this.by && this.#head!.by && !this.#say({ by: "", complete: false })) return false;
		const len = this.length(c), hash = this.codec.hashRaw(len, 0n);
		const own = this.#was.get(c), reused = own ?? this.#free.pop(), slot = reused ?? this.#next;
		try {
			writeFull(this.#data, this.codec.raw.subarray(0, len), slot * CHUNK);
			const e = new Uint8Array(ENTRY), dv = new DataView(e.buffer);
			dv.setUint32(0, slot + 1, true);
			dv.setUint32(4, len, true);
			dv.setBigUint64(8, hash, true);
			dv.setBigUint64(16, this.#check(c, e.subarray(0, 16)), true);
			writeFull(this.#index, e, ENTRIES + c * ENTRY);
		} catch {
			// The drive is full. Reads go to the network, and later there can be room again.
			if (reused !== undefined && own === undefined) this.#free.push(reused);
			this.#full = performance.now() + FULL_MS;
			this.noRoom = true;
			return false;
		}
		this.noRoom = false;
		this.#was.delete(c);
		if (reused === undefined) this.#next++;
		this.#slot[c] = slot + 1;
		this.#hash[c] = hash;
		this.confirm(c);
		this.count++;
		this.#dirty = true;
		if (this.#sure === this.chunks) this.flush();
		return true;
	}

	/**
	 * Make the store durable now. It is never necessary for correctness, so a
	 * drive that cannot do it is no error here: false, and the next one tries
	 * it again.
	 */
	flush(): boolean {
		try {
			this.#flush();
			return true;
		} catch {
			return false;
		}
	}

	/** Finish the offline copy. A data flush alone cannot keep a newly created file's name. */
	async finish(required = false): Promise<boolean> {
		try {
			if (this.#closed) throw new CodedError("state", "the image is closed");
			if (this.#owner && !this.#names && this.chunks && this.#sure === this.chunks) {
				this.#sync ??= this.#dir.syncNames!().finally(() => { this.#sync = undefined; });
				await this.#sync;
				if (this.#closed) throw new CodedError("state", "the image is closed");
				this.#names = true;
			}
			this.#flush();
			if (required && !this.complete) throw new CodedError(this.#owner ? "disk-failed" : "disk-in-use", "the image has no durable completion record");
			return this.complete;
		} catch (e) {
			if (!required) return false;
			const { code, detail } = faultOf(e);
			throw new CodedError(code === "unknown" ? "disk-failed" : code, detail, { cause: e });
		}
	}

	#flush(): void {
		if (!this.#owner) {
			// A reader sees new entries before the writer has flushed the data.
			if (this.chunks && this.#sure === this.chunks && !this.complete) {
				const head = this.#readHead();
				if (head && head.epoch === this.#head?.epoch) this.#head = head;
			}
			return;
		}
		const all = this.#names && this.chunks > 0 && this.#sure === this.chunks && !this.complete;
		// Chunks of an earlier worker can be in the cache of the system only, so "complete" needs a flush in any case.
		if (this.#dirty || all) {
			this.#data.flush();
			this.#index.flush();
			this.#dirty = false;
		}
		if (all) this.#writeHead({ ...this.#head!, complete: true, names: true, by: this.by });
	}

	/** Somebody made room on the drive. */
	retry(): void {
		this.#full = 0;
	}

	/** Change the head. False: the drive did not take it. */
	#say(change: Partial<Head>): boolean {
		try {
			this.#writeHead({ ...this.#head!, ...change });
			this.noRoom = false;
			return true;
		} catch {
			this.#full = performance.now() + FULL_MS;
			this.noRoom = true;
			return false;
		}
	}

	#writeHead(h: Head): void {
		const next = { ...h, seq: h.seq + 1 }, json = enc.encode(JSON.stringify(next));
		if (json.length > SLOT - 24) throw new Error("chunk store: the name of the image is too long");
		const buf = new Uint8Array(SLOT), dv = new DataView(buf.buffer);
		buf.set(enc.encode(MAGIC));
		dv.setUint32(8, json.length, true);
		buf.set(json, 24);
		dv.setBigUint64(16, this.codec.hash(json), true);
		writeFull(this.#index, buf, (next.seq & 1) * SLOT);
		this.#index.flush();
		this.#head = next;
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#data.close();
		this.#index.close();
		this.#reads?.close();
		this.#owner?.close();
	}
}

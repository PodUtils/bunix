// SPDX-License-Identifier: 0BSD
// The head of a file with a saved machine. A file has two slots for it, and
// the slot of the save that counts now is never written.
//
// A slot (4 KiB). The first 32 bytes are the same in each later form:
//   0 8 bytes magic   8 u32 version   12 u32 features that a reader must know
//  16 u32 length of the JSON   20 zero   24 u64 hash of the slot with this
//  field as zero   32 JSON
//
// A slot with another magic, version or feature is foreign: it is a good
// save for another release, so nobody takes it for an empty file.

import type { Codec } from "./codec.ts";
import { readSnapshot, snapshotSize, writeFull, type SyncFile } from "./files.ts";

export const SLOT = 4096;
/** The first byte after the heads. */
export const DATA = 2 * SLOT;
const MAGIC = "BXSNAP\r\n", VERSION = 3, JSON_AT = 32;

/** A full image follows the previous body in this file. */
const OFFSET = 1;

const enc = new TextEncoder(), dec = new TextDecoder();

/** The frames of one save, in one piece of the file. */
export interface Part {
	/** Each frame's checksum starts from it, so a frame of another try never passes. */
	id: string;
	at: number;
	frames: number;
	/** The end of the frames. */
	end: number;
}

export interface Head {
	/** Larger for each try of a save, in both files. */
	seq: number;
	/** The first part has all pages. Each later one has what changed since the part before it. */
	parts: Part[];
	/** The meta block. The save ends with it. */
	meta: number;
	metaBytes: number;
	metaHash: string;
	/** Pages of the machine, and how many of them are not zero. */
	total: number;
	live: number;
	/** The hash of the hashes of all pages, made from the guest's memory. */
	sum: string;
	/** This head belongs to a file whose name is durable. */
	named: boolean;
}

/** Limit the number of frame bytes that a later visit must replay. */
export function canAppend(head: Head, quick: boolean): boolean {
	const [first, ...later] = head.parts;
	if (!first || later.length >= 24) return false;
	const changes = later.reduce((n, part) => n + part.end - part.at, 0);
	const fullBytes = first.end - first.at;
	return changes === 0 || changes < fullBytes * (quick ? 1 : 0.5);
}

const whole = (...n: unknown[]) => n.every((x) => Number.isSafeInteger(x) && x as number >= 0);

/** Whether the numbers of a head can be true in a file of `size` bytes. */
function sane(h: Head, size: number, features: number): boolean {
	if (!whole(h.seq, h.meta, h.metaBytes, h.total, h.live) || !Array.isArray(h.parts) || !h.parts.length || h.live > h.total) return false;
	let end = DATA;
	for (const p of h.parts) {
		if (typeof p.id !== "string" || !whole(p.at, p.frames, p.end) || p.at < end || p.end < p.at) return false;
		end = p.end;
	}
	return (h.parts[0]!.at === DATA ? 0 : OFFSET) === features && h.meta === end && h.meta + h.metaBytes <= size;
}

/** The head in slot `n`. Null: there is none, or it is damaged. */
export function readSlot(f: SyncFile, codec: Codec, n: number): Head | "foreign" | null {
	const buf = new Uint8Array(SLOT), dv = new DataView(buf.buffer);
	if (!readSnapshot(f, buf, n * SLOT)) return null;
	if (dec.decode(buf.subarray(0, 8)) !== MAGIC) return buf.subarray(0, 8).some((x) => x) ? "foreign" : null;
	const sum = dv.getBigUint64(24, true), len = dv.getUint32(16, true);
	dv.setBigUint64(24, 0n, true);
	if (codec.hash(buf) !== sum) return null;
	const features = dv.getUint32(12, true);
	if (dv.getUint32(8, true) !== VERSION || features & ~OFFSET) return "foreign";
	if (len > SLOT - JSON_AT) return null;
	const h = JSON.parse(dec.decode(buf.subarray(JSON_AT, JSON_AT + len))) as Head;
	return sane(h, snapshotSize(f), features) ? h : null;
}

/** Durable when it returns. If it throws, nobody knows if the slot has the head. */
export function writeSlot(f: SyncFile, codec: Codec, n: number, h: Head): void {
	const json = enc.encode(JSON.stringify(h)), buf = new Uint8Array(SLOT), dv = new DataView(buf.buffer);
	if (json.length > SLOT - JSON_AT) throw new Error("snapshot: the head is too long");
	buf.set(enc.encode(MAGIC));
	dv.setUint32(8, VERSION, true);
	if (h.parts[0]!.at > DATA) dv.setUint32(12, OFFSET, true);
	dv.setUint32(16, json.length, true);
	buf.set(json, JSON_AT);
	dv.setBigUint64(24, codec.hash(buf), true);
	writeFull(f, buf, n * SLOT);
	f.flush();
}

/** Forget what slot `n` says, durably. */
export function wipeSlot(f: SyncFile, n: number): void {
	if (f.getSize() <= n * SLOT) return;
	writeFull(f, new Uint8Array(SLOT), n * SLOT);
	f.flush();
}

/** A disk collector must distinguish a wiped slot from an unreadable one. */
export function emptySlot(f: SyncFile, slot: number): boolean {
	const at = slot * SLOT, size = snapshotSize(f);
	if (size <= at) return true;
	const buf = new Uint8Array(Math.min(SLOT, size - at));
	return readSnapshot(f, buf, at) && buf.every(b => b === 0);
}

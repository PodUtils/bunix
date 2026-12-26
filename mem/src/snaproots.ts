// SPDX-License-Identifier: 0BSD
import type { Codec } from "./codec.ts";
import { readSnapshot, type SyncFile } from "./files.ts";
import type { SnapMeta } from "./guard.ts";
import { emptySlot, readSlot, type Head } from "./snaphead.ts";

export interface Save {
	f: SyncFile;
	slot: number;
	head: Head;
}

/** Read both files before a writer can choose a file to reuse. */
export function readHeads(files: readonly SyncFile[], codec: Codec) {
	const saves: Save[] = [], foreign = new Set<SyncFile>();
	let seq = 0;
	for (const f of files) {
		for (const slot of [0, 1]) {
			const head = readSlot(f, codec, slot);
			if (head === "foreign") foreign.add(f);
			if (!head || head === "foreign") continue;
			seq = Math.max(seq, head.seq);
			if (metaOf(codec, f, head) !== null) saves.push({ f, slot, head });
		}
	}
	saves.sort((a, b) => b.head.seq - a.head.seq);
	return { saves, foreign, seq };
}

/** Recovery can select a compatible head before the last publication. */
export function newest(saves: readonly Save[]): Save | undefined {
	let latest = saves[0];
	for (const s of saves) if (!latest || s.head.seq > latest.head.seq) latest = s;
	return latest;
}

const enc = new TextEncoder(), dec = new TextDecoder();

export function metaHash(codec: Codec, h: Pick<Head, "parts">, bytes: Uint8Array): string {
	return codec.hash(bytes, codec.hash(enc.encode(h.parts.at(-1)!.id))).toString(16);
}

export function metaOf(codec: Codec, f: SyncFile, h: Head): string | null {
	const bytes = new Uint8Array(h.metaBytes);
	// A single bad read can hide the only save and let a writer reuse its file.
	for (let attempt = 0; attempt < 2; attempt++) {
		if (!readSnapshot(f, bytes, h.meta)) return null;
		if (metaHash(codec, h, bytes) === h.metaHash) return dec.decode(bytes);
	}
	return null;
}

/** Every disk point named by a RAM head. An unknown slot prevents collection. */
export function retainedPoints(files: readonly SyncFile[], codec: Codec): ReadonlySet<string> | null {
	const roots = new Set<string>();
	for (const f of files) {
		// A cached replacement can disappear on a power cut. Settle it before releasing its predecessor.
		f.flush();
		for (const slot of [0, 1]) {
			const head = readSlot(f, codec, slot);
			if (!head && emptySlot(f, slot)) continue;
			if (!head || head === "foreign") return null;
			const text = metaOf(codec, f, head);
			if (!text) return null;
			const meta = JSON.parse(text) as SnapMeta;
			if (meta?.version !== 2 || !Array.isArray(meta.disks)) return null;
			for (const disk of meta.disks) {
				if (!disk || typeof disk.identity !== "string" || !Number.isSafeInteger(disk.gen)) return null;
				if (disk.point === undefined) continue;
				if (typeof disk.point !== "string" || !disk.point) return null;
				roots.add(disk.point);
			}
		}
	}
	return roots;
}

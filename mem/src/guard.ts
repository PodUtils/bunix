// SPDX-License-Identifier: 0BSD
// The rule that ties a snapshot to the disks of its machine.
//
// A snapshot holds what the guest's kernel believes about its file systems.
// If a disk has one block that is newer than the snapshot, a resume damages
// the file system. So a snapshot is good only for the exact disk contents it
// was taken with, and these three duties keep that true:
//
// 1. The disk has a generation number that is on stable storage. The first
//    write (also a discard) after an open and after a seal makes the number
//    larger, and that is durable BEFORE the write reaches any file.
// 2. seal() returns the number, and settles when all contents of that moment
//    are durable. No write happens between seal() and the freeze's end.
// 3. A resume needs, for each disk, the same identity and the same number. The
//    root image is a disk too: its identity has its size and its validator.
// The kernel build, the CPU count and the memory size must be the same also.
//
// It follows: a snapshot that matches is a snapshot with no write after it.
// A crash before the snapshot's head is durable leaves no snapshot; a crash
// after the guest wrote again leaves one that does not match. Both cases are
// a cold boot from the disk, whose journal does the repair.
//
// Swap on a disk is part of the machine's memory, and the same rule covers it.

import type { SnapFile } from "./snapfile.ts";

/** What a snapshot records about one disk (the SDK's DiskSnapshotState without overlays). */
export interface DiskState {
	name: string;
	identity: string;
	gen: number;
	/** Changes when something else than this machine wrote the disk, if the disk can tell. */
	stamp?: string;
}

/** What a disk must have to be in a machine that can freeze. The SDK's BlockDevice has it. */
export interface GuardedDisk {
	/** The state now. It throws if the disk cannot be part of a snapshot. */
	snapshotState?(): DiskState;
	/** Start to make the contents durable, and end the generation: duty 2. */
	snapshotSeal?(): { state: DiskState; done: Promise<void> };
}

/** The meta block of a snapshot file. */
export interface SnapMeta {
	version: 1;
	/** Names the kernel build. Another build cannot read the memory. */
	kernelId: string;
	/** The number of CPUs that the machine was asked to have. */
	cpus: number;
	memoryBytes: number;
	savedAt: number;
	disks: DiskState[];
	/** The SDK's host state: clock, console, devices, terminal sessions. */
	host: Record<string, unknown>;
}

/** The machine that wants to resume. */
export interface MachineNow {
	kernelId: string;
	cpus: number;
	memoryBytes: number;
	disks: readonly GuardedDisk[];
}

/** A stopped machine from another place than the snapshot file, for example the one that a site gives each new user. */
export interface MachineSource {
	meta: SnapMeta;
	/** Write the saved pages into `dst`, and clear the pages below `usedEnd` that it does not have. */
	load(dst: Uint8Array, usedEnd: number): Promise<{ pages: number; bytes: number; ms: number }>;
}

export type Match = { ok: true; meta: SnapMeta } | { ok: false; why: string };

/** Why `disks` are not in the state of `saved`, or null if they are. */
export function disksDiffer(saved: readonly DiskState[], disks: readonly GuardedDisk[]): string | null {
	if (saved.length !== disks.length) return `the snapshot has ${saved.length} disks, the machine has ${disks.length}`;
	for (const [i, s] of saved.entries()) {
		let now: DiskState;
		try {
			const d = disks[i]!;
			if (!d.snapshotState) return `disk ${i} has no generation number`;
			now = d.snapshotState();
		} catch (e) {
			return `disk ${i}: ${(e as Error).message}`;
		}
		if (now.identity !== s.identity) return `disk ${i} is another disk (${now.name}, not ${s.name})`;
		if (now.gen !== s.gen) return `disk ${i} (${now.name}) was written after the snapshot (generation ${now.gen}, not ${s.gen})`;
		if ((now.stamp ?? "") !== (s.stamp ?? "")) return `disk ${i} (${now.name}) was changed by another program`;
	}
	return null;
}

/**
 * Whether the snapshot in `file` still matches the machine and its disks.
 * This is the one place that decides about a resume. Call it with the disks
 * open and before anything writes to them.
 */
export function snapshotMatches(file: SnapFile, now: MachineNow): Match {
	if (!file.present) return { ok: false, why: "there is no snapshot" };
	return metaMatches(file.meta<SnapMeta>(), now);
}

/** The same rule for a meta block from any place. */
export function metaMatches(meta: SnapMeta | null, now: MachineNow): Match {
	if (!meta || meta.version !== 1) return { ok: false, why: "the snapshot's meta block is damaged" };
	if (meta.kernelId !== now.kernelId) return { ok: false, why: "the snapshot is from another kernel build" };
	if (meta.cpus !== now.cpus) return { ok: false, why: `the snapshot has ${meta.cpus} CPUs, the machine has ${now.cpus}` };
	if (meta.memoryBytes !== now.memoryBytes) return { ok: false, why: `the snapshot has ${meta.memoryBytes / 1048576} MiB of memory, the machine has ${now.memoryBytes / 1048576}` };
	const why = disksDiffer(meta.disks, now.disks);
	return why ? { ok: false, why } : { ok: true, meta };
}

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
// The kernel, the CPU count, the memory size and the ABI of a restore must be
// the same also. The ABI is one name for all that the saved host state depends
// on beside the kernel: the SDK that wrote it and the devices of the machine.
//
// It follows: a snapshot that matches is a snapshot with no write after it.
// A crash before the snapshot's head is durable leaves no snapshot; a crash
// after the guest wrote again leaves one that does not match. Both cases are
// a cold boot from the disk, whose journal does the repair.
//
// Swap on a disk is part of the machine's memory, and the same rule covers it.

import type { Code } from "./codes.ts";
import type { SnapFile } from "./snapfile.ts";

/** What a snapshot records about one disk (the SDK's DiskSnapshotState without overlays). */
export interface DiskState {
	name: string;
	identity: string;
	gen: number;
	/** Changes when something else than this machine wrote the disk, if the disk can tell. */
	stamp?: string;
	/** Opaque reference to an immutable disk point. The seal makes it durable. */
	point?: string;
}

/** A checked, private disk view. Closing it discards any unused resources. */
export interface DiskPointView {
	/** Select the map on this open handle only. The live disk on storage stays intact. */
	activate(): void;
	/** After activation the disk handle owns the selected map. */
	close(): void;
}

/** What a disk must have to be in a machine that can freeze. The SDK's BlockDevice has it. */
export interface GuardedDisk {
	/** The state now. It throws if the disk cannot be part of a snapshot. */
	snapshotState?(): DiskState;
	/** Under the exclusive disk lock, check the map, ancestry and completion record.
	 * Return null if a newer protected write could be lost. Never change the live disk here. */
	openSnapshotPoint?(point: Readonly<DiskState>): Promise<DiskPointView | null>;
	/** Save the sealed map before the RAM writer publishes its head. */
	retainSnapshotPoint?(state: DiskState): Promise<string>;
	/** Retire only this machine's unreferenced points. Keep points with a live view. */
	collectSnapshotPoints?(roots: ReadonlySet<string>): Promise<void>;
	/** Start to make the contents durable, and end the generation: duty 2. */
	snapshotSeal?(): { state: DiskState; done: Promise<void> };
}

/** The meta block of a snapshot file. */
export interface SnapMeta {
	version: 2;
	/** Names the kernel build. Another build cannot read the memory. */
	kernelId: string;
	/** Names the form of `host` and the set of devices. */
	abi: string;
	/** The online CPUs in the saved kernel. */
	cpus: number;
	/** The CPU count in the profile used for this boot. */
	requestedCpus?: number;
	memoryBytes: number;
	savedAt: number;
	disks: DiskState[];
	/** The SDK's host state: clock, console, devices, terminal sessions. */
	host: Record<string, unknown>;
	/** What the page wants back with the memory. */
	page?: PageState;
	/** The same for the hooks of the worker (Vm.onParked). */
	hooks?: unknown;
}

/** The state of the page at a save. */
export interface PageState {
	/** From the page (MachineOptions.pageState), for example the text on its terminal. */
	text: string;
	/** The console output after `text`, in base64. */
	tail: string;
}

/** The machine that wants to resume. */
export interface MachineNow {
	kernelId: string;
	abi: string;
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

export type Match = { ok: true; meta: SnapMeta } | ({ ok: false } & Differs);
export interface Differs {
	code: Code;
	detail: string;
}

/**
 * The snapshot is of no use for this start, but it is a good one for the
 * release that made it, or at another time, as long as no disk is written.
 * So it stays.
 */
export const goodElsewhere = (code: Code): boolean => /^(snapshot-other-(kernel|abi|cpus|memory)|disk-failed)$/.test(code);

/** Why `disks` are not in the state of `saved`, or null if they are. */
export function disksDiffer(saved: readonly DiskState[], disks: readonly GuardedDisk[]): Differs | null {
	const other = (detail: string): Differs => ({ code: "snapshot-other-disk", detail });
	if (saved.length !== disks.length) return other(`${saved.length} disks, the machine has ${disks.length}`);
	for (const [i, s] of saved.entries()) {
		let now: DiskState;
		try {
			const d = disks[i]!;
			if (!d.snapshotState) return other(`disk ${i} has no generation number`);
			now = d.snapshotState();
		} catch (e) {
			// Nobody knows if it is another disk.
			return { code: "disk-failed", detail: `disk ${i}: ${(e as Error).message}` };
		}
		if (now.identity !== s.identity) return other(`disk ${i} is ${now.name}, not ${s.name}`);
		if (now.gen !== s.gen) return { code: "snapshot-old", detail: `disk ${i} (${now.name}) has the generation ${now.gen}, not ${s.gen}` };
		if ((now.stamp ?? "") !== (s.stamp ?? "")) return { code: "snapshot-old", detail: `disk ${i} (${now.name}) was changed by another program` };
	}
	return null;
}

/**
 * Whether the snapshot in `file` still matches the machine and its disks.
 * This is the one place that decides about a resume. Call it with the disks
 * open and before anything writes to them.
 */
export function snapshotMatches(file: SnapFile, now: MachineNow): Match {
	if (!file.present) return file.foreign ? { ok: false, code: "snapshot-other-abi", detail: "a file of another version" } : { ok: false, code: "snapshot-none", detail: "" };
	return metaMatches(file.meta<SnapMeta>(), now);
}

/** The same profile can resume the CPUs it received when it booted. */
export function cpuMismatch(meta: SnapMeta, requested: number): Differs | null {
	if (meta.cpus === requested || meta.requestedCpus === requested) return null;
	return { code: "snapshot-other-cpus", detail: `the save has ${meta.cpus} CPUs, this start requests ${requested}` };
}

/** The same rule for a meta block from any place. */
export function metaMatches(meta: SnapMeta | null, now: MachineNow): Match {
	const no = (code: Code, detail: string): Match => ({ ok: false, code, detail });
	if (!meta) return no("snapshot-damaged", "the meta block");
	if (meta.version !== 2) return no("snapshot-other-abi", `version ${meta.version} of the meta block`);
	// The disks first: if they moved on, no release can use the snapshot.
	const disks = disksDiffer(meta.disks, now.disks);
	if (disks) return { ok: false, ...disks };
	return profileMatches(meta, now);
}

/** Check the part of a complete recovery point that does not depend on disk selection. */
export function profileMatches(meta: SnapMeta, now: MachineNow): Match {
	const no = (code: Code, detail: string): Match => ({ ok: false, code, detail });
	if (meta.kernelId !== now.kernelId) return no("snapshot-other-kernel", `${meta.kernelId}, not ${now.kernelId}`);
	if (meta.abi !== now.abi) return no("snapshot-other-abi", `${meta.abi}, not ${now.abi}`);
	const topology = cpuMismatch(meta, now.cpus);
	if (topology) return { ok: false, ...topology };
	if (meta.memoryBytes !== now.memoryBytes) return no("snapshot-other-memory", `${meta.memoryBytes / 1048576} MiB, not ${now.memoryBytes / 1048576}`);
	return { ok: true, meta };
}

// SPDX-License-Identifier: 0BSD
import { codeOf, CodedError } from "./codes.ts";
import { disksDiffer, profileMatches, type DiskPointView, type GuardedDisk, type MachineNow, type Match, type SnapMeta } from "./guard.ts";
import type { SnapFile } from "./snapfile.ts";
import { checkSnapshot } from "./vm-snapshot.ts";

/** Before guest I/O, choose one RAM image and the exact disk views it names. */
export async function openRecoveryPoint(snap: SnapFile, now: MachineNow, fresh?: boolean): Promise<Match> {
	const match = checkSnapshot(snap, now, fresh);
	if (match.ok || (match.code !== "snapshot-old" && match.code !== "snapshot-other-disk")) return match;
	const found = await snap.findRecovery(async () => {
		const meta = snap.meta<SnapMeta>();
		if (!meta || meta.version !== 2 || !profileMatches(meta, now).ok || meta.disks.length !== now.disks.length) return null;
		return await prepare(snap, meta, now) ? meta : null;
	});
	return found ? { ok: true, meta: found } : match;
}

async function prepare(snap: SnapFile, meta: SnapMeta, now: MachineNow): Promise<boolean> {
	const views: DiskPointView[] = [];
	try {
		for (const [index, saved] of meta.disks.entries()) {
			const disk = now.disks[index]!;
			if (!disk.snapshotState) return false;
			const live = disk.snapshotState();
			if (live.identity !== saved.identity || (live.stamp ?? "") !== (saved.stamp ?? "")) return false;
			if (live.gen === saved.gen) continue;
			if (live.gen < saved.gen || typeof saved.point !== "string" || !saved.point || !disk.openSnapshotPoint) return false;
			const view = await disk.openSnapshotPoint(saved);
			if (!view) return false;
			views.push(view);
		}
		// Release every prepared view on error. Until activation all drives still show their live data.
		try {
			await snap.verify();
		} catch (error) {
			if (codeOf(error) !== "snapshot-damaged") throw error;
			return false;
		}
		for (const view of views) view.activate();
		const wrong = disksDiffer(meta.disks, now.disks);
		if (wrong) throw new CodedError("disk-failed", wrong.detail);
		return true;
	} finally {
		for (const view of views.reverse()) view.close();
	}
}

/** A failed collection costs space. It cannot invalidate the new RAM head. */
export async function collectDiskPoints(snap: SnapFile, disks: readonly GuardedDisk[], log: (m: string) => void): Promise<void> {
	if (!disks.some(disk => disk.collectSnapshotPoints)) return;
	try {
		await snap.collectPoints(async roots => {
			for (const disk of disks) await disk.collectSnapshotPoints?.(roots);
		});
	} catch (error) {
		log(`disk point cleanup: ${(error as Error).message}`);
	}
}

/** Drop orphans of interrupted saves before asking for room for the next point. */
export async function retainDiskPoints(snap: SnapFile, disks: readonly GuardedDisk[], meta: SnapMeta, log: (m: string) => void): Promise<void> {
	if (!disks.some(d => d.retainSnapshotPoint)) return;
	await collectDiskPoints(snap, disks, log);
	for (const [i, disk] of disks.entries()) {
		const state = meta.disks[i]!;
		if (disk.retainSnapshotPoint) state.point = await disk.retainSnapshotPoint(state);
	}
}

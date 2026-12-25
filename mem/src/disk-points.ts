// SPDX-License-Identifier: 0BSD
import { codeOf, CodedError } from "./codes.ts";
import { disksDiffer, profileMatches, snapshotMatches, type DiskPointView, type GuardedDisk, type MachineNow, type Match, type SnapMeta } from "./guard.ts";
import type { SnapFile } from "./snapfile.ts";

/** Before guest I/O, choose one RAM image and the exact disk views it names. */
export async function openRecoveryPoint(snap: SnapFile, now: MachineNow, fresh?: boolean): Promise<Match> {
	if (fresh) return { ok: false, code: "snapshot-unwanted", detail: "" };
	const match = snapshotMatches(snap, now);
	if (match.ok) return match;
	if (match.code === "disk-failed") throw new CodedError(match.code, match.detail);
	// The newest head can fail a later read or belong to another machine.
	if (!snap.present || !["snapshot-damaged", "snapshot-other-kernel", "snapshot-other-abi", "snapshot-other-memory",
		"snapshot-other-cpus", "snapshot-old", "snapshot-other-disk"].includes(match.code)) return match;
	let refusal: CodedError | undefined;
	let damaged = false;
	const found = await snap.findRecovery(async () => {
		const meta = snap.meta<SnapMeta>();
		if (!meta || meta.version !== 2 || meta.disks.length !== now.disks.length) return null;
		const profile = profileMatches(meta, now);
		if (!profile.ok && profile.code !== "snapshot-other-cpus") return null;
		const result = await prepare(snap, meta, now, profile.ok);
		if (result !== "ready") {
			damaged ||= result === "damaged";
			return null;
		}
		if (profile.ok) return meta;
		// Keep searching. Another complete pair can fit the requested profile.
		refusal ??= new CodedError(profile.code, profile.detail);
		return null;
	});
	if (found) return { ok: true, meta: found };
	if (refusal) throw refusal;
	if (match.code === "snapshot-other-cpus") {
		// The initial disks matched. Keep them intact if the RAM check failed.
		if (damaged) throw new CodedError("snapshot-damaged", "no complete RAM image matches the disks");
		throw new CodedError("disk-failed", "the disks changed during recovery");
	}
	return match;
}

async function prepare(snap: SnapFile, meta: SnapMeta, now: MachineNow, activate: boolean): Promise<"ready" | "wrong-disk" | "damaged"> {
	const views: DiskPointView[] = [];
	try {
		for (const [index, saved] of meta.disks.entries()) {
			const disk = now.disks[index]!;
			if (!disk.snapshotState) return "wrong-disk";
			const live = disk.snapshotState();
			if (live.identity !== saved.identity || (live.stamp ?? "") !== (saved.stamp ?? "")) return "wrong-disk";
			if (live.gen === saved.gen) continue;
			if (live.gen < saved.gen || typeof saved.point !== "string" || !saved.point || !disk.openSnapshotPoint) return "wrong-disk";
			const view = await disk.openSnapshotPoint(saved);
			if (!view) return "wrong-disk";
			views.push(view);
		}
		// Release every prepared view on error. Until activation all drives still show their live data.
		try {
			await snap.verify();
		} catch (error) {
			if (codeOf(error) !== "snapshot-damaged") throw error;
			return "damaged";
		}
		if (!activate) return "ready";
		for (const view of views) view.activate();
		const wrong = disksDiffer(meta.disks, now.disks);
		if (wrong) throw new CodedError("disk-failed", wrong.detail);
		return "ready";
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

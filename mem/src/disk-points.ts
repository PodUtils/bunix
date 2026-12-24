// SPDX-License-Identifier: 0BSD
import { codeOf, CodedError } from "./codes.ts";
import { disksDiffer, profileMatches, type DiskPointView, type MachineNow, type Match, type SnapMeta } from "./guard.ts";
import type { SnapFile } from "./snapfile.ts";
import { checkSnapshot } from "./vm-snapshot.ts";

/** Before guest I/O, choose one RAM image and the exact disk views it names. */
export async function openRecoveryPoint(snap: SnapFile, now: MachineNow, fresh?: boolean): Promise<Match> {
	const match = checkSnapshot(snap, now, fresh);
	if (match.ok || match.code !== "snapshot-old") return match;
	const meta = snap.meta<SnapMeta>();
	if (!meta || meta.version !== 2 || !meta.disks.some(s => s.point) || !profileMatches(meta, now).ok) return match;

	const views: DiskPointView[] = [];
	try {
		for (const [index, saved] of meta.disks.entries()) {
			const disk = now.disks[index]!;
			const live = disk.snapshotState!();
			if (live.identity !== saved.identity || (live.stamp ?? "") !== (saved.stamp ?? "")) return match;
			if (live.gen === saved.gen) continue;
			if (live.gen < saved.gen || typeof saved.point !== "string" || !saved.point || !disk.openSnapshotPoint) return match;
			const view = await disk.openSnapshotPoint(saved);
			if (!view) return match;
			views.push(view);
		}
		// Release every prepared view on error. Until activation all drives still show their live data.
		try {
			await snap.verify();
		} catch (error) {
			if (codeOf(error) !== "snapshot-damaged") throw error;
			return { ...match, detail: match.detail + ". The retained RAM failed its check." };
		}
		for (const view of views) view.activate();
		const wrong = disksDiffer(meta.disks, now.disks);
		if (wrong) throw new CodedError("disk-failed", wrong.detail);
		return { ok: true, meta };
	} finally {
		for (const view of views.reverse()) view.close();
	}
}

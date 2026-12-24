// SPDX-License-Identifier: 0BSD
import type { KernelSnapshot } from "unkernel-sdk/core/snapshot.ts";
import { CodedError } from "./codes.ts";
import { goodElsewhere, snapshotMatches, type Differs, type SnapMeta, type MachineNow, type Match } from "./guard.ts";
import type { SnapFile } from "./snapfile.ts";

/** Check the open disks before deciding whether a change of CPU profile can start. */
export function checkSnapshot(snap: SnapFile, now: MachineNow, fresh: boolean | undefined): Match {
	if (fresh) return { ok: false, code: "snapshot-unwanted", detail: "" };
	const match = snapshotMatches(snap, now);
	if (!match.ok && (match.code === "snapshot-other-cpus" || match.code === "disk-failed")) {
		throw new CodedError(match.code, match.detail);
	}
	return match;
}

/** Prepare the files for a cold boot. True schedules the existing release cleanup. */
export async function prepareColdBoot(snap: SnapFile, reason: Differs): Promise<boolean> {
	// A matching disk point can still use this RAM. A cold boot must not erase it.
	if (reason.code === "snapshot-old" || reason.code === "snapshot-other-disk") return false;
	if (snap.foreign || snap.present && (goodElsewhere(reason.code) || reason.code === "snapshot-unwanted")) return true;
	await snap.clear();
	return false;
}

interface BootHandle { close?(): void }
type Keep = <T extends BootHandle>(handle: T) => T;

/** Close each handle if startup fails, including parallel opens that finish later. */
export async function withBootHandles<T>(start: (keep: Keep) => Promise<T>): Promise<T> {
	const handles: BootHandle[] = [];
	let failed = false;
	const close = (handle: BootHandle) => {
		try { handle.close?.(); } catch { /* Keep the startup error. */ }
	};
	try {
		return await start(handle => {
			if (failed) close(handle);
			else handles.push(handle);
			return handle;
		});
	} catch (error) {
		failed = true;
		for (const handle of handles.reverse()) close(handle);
		throw error;
	}
}

export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The kernel asks for RAM after it allocates its memory. */
export function restoreMemory(meta: SnapMeta, load: NonNullable<KernelSnapshot["load"]>): KernelSnapshot {
	const host = meta.host as Omit<KernelSnapshot, "memory" | "input" | "load"> & { input: string };
	return { ...host, input: unb64(host.input), memory: new Uint8Array(0), memoryBytes: meta.memoryBytes, load };
}

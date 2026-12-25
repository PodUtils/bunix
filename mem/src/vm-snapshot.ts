// SPDX-License-Identifier: 0BSD
import type { KernelSnapshot } from "unkernel-sdk/core/snapshot.ts";
import { goodElsewhere, type Differs, type SnapMeta } from "./guard.ts";
import type { SnapFile } from "./snapfile.ts";

/** Prepare the files for a cold boot. True schedules the existing release cleanup. */
export async function prepareColdBoot(snap: SnapFile, reason: Differs): Promise<boolean> {
	// An earlier head can still fit its disk even if the newest metadata is damaged.
	if (reason.code === "snapshot-damaged" || reason.code === "snapshot-old" || reason.code === "snapshot-other-disk") return false;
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

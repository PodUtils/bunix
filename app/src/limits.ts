// SPDX-License-Identifier: 0BSD
// The numbers behind the dialog "Memory and storage": what this PC has, what
// is sensible, and what a limit leaves for Linux. No DOM.

const MiB = 1048576, GiB = 1024;

/** The least and the most memory of a machine in MiB. The kernel has 32-bit addresses. */
export const MEMORY = { least: 256, most: 3584, step: 16 };

export type Advice = "good" | "tight" | "much" | "too-much";

/**
 * Whether a size of memory is sensible. `device`: GiB of memory of the PC as
 * the browser tells it (a rough number, and in some browsers at most 8), or
 * undefined.
 */
export function memoryAdvice(mib: number, usual: number, device?: number): Advice {
	if (device && mib > device * GiB * 0.5) return "too-much";
	if (device && mib > device * GiB * 0.25) return "much";
	return mib < usual ? "tight" : "good";
}

/** The number that the user typed, or null if it is no size that works. */
export function memoryOf(text: string): number | null {
	const n = Number(text.trim().replace(/\s*(mib|mb)$/i, ""));
	if (!Number.isFinite(n) || n < MEMORY.least || n > MEMORY.most) return null;
	return Math.round(n / MEMORY.step) * MEMORY.step;
}

/** The sizes to offer, without those that are more than half of the PC. */
export function memoryChoices(usual: number, now: number, device?: number): number[] {
	const all = [MEMORY.least, usual, now, 768, 1024, 1536, 2048, 3072];
	return [...new Set(all)].filter((n) => n === now || n === usual || memoryAdvice(n, usual, device) !== "too-much").sort((a, b) => a - b);
}

/** What takes space on the drive of the PC, in bytes. */
export interface DriveUse {
	/** Files and programs of Linux: the files of the disk. */
	changes: number;
	/** The system image, and its size when all of it is here. */
	image: number;
	imageAll: number;
	/** The saved memory, and the most that it can take. */
	memory: number;
	memoryAll: number;
}

export const usedOf = (u: DriveUse): number => u.changes + u.image + u.memory;

/**
 * Bytes of a limit that the files of the disk can take. The image and the
 * saved memory grow by themselves, so their complete size is taken off.
 */
export const forChanges = (driveMiB: number, u: Pick<DriveUse, "imageAll" | "memoryAll">): number => Math.max(0, driveMiB * MiB - u.imageAll - u.memoryAll);

/** Space that the disk needs beside the data: its reserve, two open segments, and some garbage. */
const SPARE = 512 * MiB;

/** The least limit in GiB: what is in use now and what the disk needs to work. `live`: bytes of the disk that Linux still needs. */
export function leastDrive(u: DriveUse, live: number): number {
	const bytes = u.imageAll + u.memoryAll + live / 0.9 + SPARE;
	return Math.ceil(bytes / (GiB * MiB) * 2) / 2;
}

/** The limit that the user typed in GB, or null. */
export function driveOf(text: string, least: number): number | null {
	const n = Number(text.trim().replace(",", ".").replace(/\s*(gib|gb)$/i, ""));
	return Number.isFinite(n) && n >= least && n <= 256 ? Math.round(n * GiB) : null;
}

/** The size of the disk that Linux sees, in GiB: whole numbers, never smaller than now. */
export function diskOf(text: string, now: number): number | null {
	const n = Number(text.trim().replace(/\s*(gib|gb)$/i, ""));
	return Number.isInteger(n) && n >= now && n <= 1024 ? n : null;
}

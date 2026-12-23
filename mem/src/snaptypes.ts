// SPDX-License-Identifier: 0BSD
// What a save and a load (snapfile.ts) take and tell.

export interface SaveStats {
	/** Pages written, and pages left out because they are free, zero, or as in the save before. */
	pages: number;
	freePages: number;
	zeroPages: number;
	samePages: number;
	/** Pages that a load of this save brings back. */
	live: number;
	/** Bytes written. */
	bytes: number;
	/** Bytes of the whole save. */
	size: number;
	ms: number;
	flushMs: number;
	/** The time to read the new part back and compare it. */
	verifyMs: number;
	/** The save survives a power cut. False: the names of new files are not safe yet, and some time later they are. */
	named: boolean;
}

export interface LoadStats {
	/** Time in frame reads and unpacking, when the source measures them. */
	readMs?: number;
	unpackMs?: number;
	/** Pages of the machine that are not zero. */
	pages: number;
	bytes: number;
	ms: number;
}

export interface SaveOptions {
	/** Stops the save. The one before it is as it was. */
	signal?: AbortSignal;
	/** There is little time: write only the changes if that is possible at all, do not read them back, and leave the cleaning for later. A load checks all of it. */
	quick?: boolean;
}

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
	/** The name of the file that holds this save is durable. */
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
	/** There is little time: prefer a delta within the replay limit, skip its readback, and defer cleanup. A load checks all of it. */
	quick?: boolean;
	/** Prefer a delta and defer cleanup at page close, even when the disk point requires readback. */
	closing?: boolean;
}

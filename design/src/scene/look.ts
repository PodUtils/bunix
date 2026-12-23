// SPDX-License-Identifier: 0BSD
// What the cloth shows, for the scene and for the still picture.

import type { Cloth, PartId } from "../draft.ts";

/**
 * "preview": the cloth that a person would get; "bare": the warp alone;
 * "making": it grows with `part`; "fault": some rows of the part `at` are
 * missing, and a thread is loose.
 */
export type Pose = "preview" | "bare" | "making" | "awake" | "asleep" | "fault";
export interface Look {
	cloth: Cloth;
	pose: Pose;
	/** How much is woven, 0 to 1. */
	part: number;
	/** The part with the fault. */
	at?: PartId;
}
/** What hangs out when the cloth is rolled up. */
export const ASLEEP = 1.64;

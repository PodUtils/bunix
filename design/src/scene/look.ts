// SPDX-License-Identifier: 0BSD
// What the cloth shows, for the scene and for the still picture.

import { ENDS, type Cloth, type PartId } from "../draft.ts";
import { PICKS, WIDTH } from "./geometry.ts";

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

/** The label with the logo of the system: half of its size, and its middle as an end and a pick. It is at the left, above the threads of the programs. */
export const LABEL = .36;
export function labelOf(c: Cloth): [number, number] {
	const below = c.parts.find((p) => p.id === "programs" && p.picks) ?? c.parts.find((p) => p.id === "settings")!;
	return [8 + LABEL * ENDS / WIDTH, below.from - (LABEL + .1) * PICKS];
}

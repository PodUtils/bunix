// SPDX-License-Identifier: 0BSD
// What a session (session.ts) gets from the page, and what it says about itself.

import type { StorageOrder } from "./storage.ts";
import type { Machine, MachineOptions } from "../../mem/src/machine.ts";
import type { SaveTimes } from "../../mem/src/plan.ts";
import type { Content } from "./content.ts";
import type { Host } from "./host.ts";
import type { MachineRecord, Machines } from "./machines.ts";
import type { Release } from "./release.ts";
import type { Config } from "./site.ts";
import type { Decide } from "./without.ts";

/** The steps of a start, in their order. */
export type Step = "kernel" | "disk" | "memory" | "boot" | "name" | "ready";
export type SessionState = "off" | "starting" | "running" | "saving" | "asleep" | "failed" | "gone";

export interface SessionOptions {
	host: Host;
	machines: Machines;
	content: Content;
	record: MachineRecord;
	release: Release;
	/** The release of the site now: the machine gets its kernel at a clean restart. */
	newest?: Release | null;
	/** The page made the machine now, and it has no disk yet. */
	fresh: boolean;
	config: Config;
	page: URL;
	/** The directory of the page's own scripts. */
	base: string;
	relay: string[];
	open: (o: MachineOptions) => Promise<Machine>;
	/** What the user chose for the storage (storage-page.ts), asked at each start. */
	storage?: (r: MachineRecord, release: Release) => Promise<StorageOrder>;
	/** The text on the terminal, for each save. */
	pageState?: () => string;
	times?: Partial<SaveTimes>;
	/** Save the machine by itself, while it runs and when the page closes. Default true. Setup and the build of the golden machine do it themselves. */
	auto?: boolean;
	/** Take these in place of the usual ones. For the tests. */
	machine?: Partial<MachineOptions>;
	extra?: object;
	/** Files of these features are missing, and do not come. True: start without them. False: try again. Not there: the start fails. */
	without?: Decide;
	/** Start from the disk: use no golden machine and no saved memory. */
	cold?: boolean;
	/** Fetch the rest of the image after the prompt. Default true. */
	background?: boolean;
	/** Keep a list of all reads of the image, for the build. */
	trace?: boolean;
}

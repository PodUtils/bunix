// SPDX-License-Identifier: 0BSD
// The plain data of a Machine (machine.ts): its options, states and numbers.

import type { Machine } from "./machine.ts";
import type { PolicyOptions } from "./policy.ts";
import type { View } from "./view.ts";
import type { BootReport, FreezeReport, VmConfig, VmStats } from "./vm-config.ts";

export type State = "off" | "starting" | "running" | "freezing" | "frozen" | "parked" | "suspended";

export interface MachineOptions extends Omit<VmConfig, "module" | "codec"> {
	/** The compiled kernel and the bytes of codec.wasm, if the page has them already. */
	module?: WebAssembly.Module;
	codec?: ArrayBuffer;
	/** URLs of the kernel and of the workers' directory. Default: next to this script. */
	kernelUrl?: string;
	base?: string;
	/** A Wisp server for the guest's network. Without it the guest has no network card. */
	wisp?: string;
	/**
	 * Another network worker than net-worker.js. It must take the messages
	 * ToNet (net-worker.ts). A worker that is given as an object belongs to
	 * the caller, and close() does not end it.
	 */
	netWorker?: string | Worker;
	/** Another entry of the kernel's worker than vm-worker.js (serve-vm.ts). */
	vmWorker?: string;
	/** Called with the machine before it starts, to listen to its first events. */
	onCreate?: (m: Machine) => void;
	/** A text of the page that each save keeps, for example what is on its terminal. BootReport.page has it after a resume. */
	pageState?: () => string;
	/** Whether the user sees the machine. Default: the document, or always where there is none. */
	view?: View;
	/** Makes the workers. Default: new Worker(). */
	makeWorker?: (url: URL, name: string) => Worker;
	/** When to compact without being asked; false: never. */
	policy?: Partial<PolicyOptions> | false;
	/** A disk of this machine is left out, because it isn't whole. Then MachineStats.offline is never true. */
	partial?: boolean;
	/** How often stats() is refreshed and the policy runs. Default 2 s. */
	everyMs?: number;
}

export interface Compaction {
	at: number;
	/** The guest's pause, from the freeze to the resumed guest's first answer. */
	ms: number;
	freeze: FreezeReport;
	boot: BootReport;
	/** Estimated bytes of guest memory that the renderer held before, and holds now. */
	before: number;
	after: number;
}

export interface MachineStats extends VmStats {
	state: State;
	/** Bytes of RAM that the image cache of the host holds. */
	hostCacheBytes: number;
	lastCompaction: Compaction | null;
	compactions: number;
}

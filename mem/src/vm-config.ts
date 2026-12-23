// SPDX-License-Identifier: 0BSD
// The words between the page, its hooks and the kernel's worker (vm.ts).

import type { CreateKernelOptions } from "unkernel-sdk/core/instance.ts";
import type { BlockDevice } from "unkernel-sdk/core/block.ts";
import type { OpfsDisk } from "unkernel-sdk/core/opfs-disk.ts";
import type { GuestMem } from "./agent.ts";
import type { Differs, GuardedDisk, MachineNow, MachineSource, PageState } from "./guard.ts";
import type { ImageSource, ImageStats } from "./image.ts";
import type { LoadStats, SaveStats } from "./snapfile.ts";
import type { Vm } from "./vm.ts";

/** Plain data: the page posts it to the worker. */
export interface VmConfig {
	/** The compiled kernel. The page compiles it once for all workers. */
	module: WebAssembly.Module;
	/** Names the kernel build, for the snapshot. */
	kernelId: string;
	/** Names the form of the saved host state and the set of devices, for the snapshot (guard.ts). */
	abi: string;
	/** The bytes of codec.wasm. */
	codec: ArrayBuffer;
	/** The directory of the snapshot of this machine. */
	dir: string;
	/** The storage bucket of all directories here. Default: the root of the origin. */
	bucket?: string;
	/** The root image. */
	image?: {
		sha256: string;
		size: number;
		/** The directory of its chunks. Machines with the same image share it. */
		dir: string;
		/** Hashes of the chunks, from the publisher (image.ts). */
		hashes?: Uint8Array | null;
		/** Where it is, if VmHooks.imageSource does not say it. */
		url?: string;
		ramMiB?: number;
		idleMs?: number;
		/** Keep a list of all reads (CachedImage.trace). */
		trace?: boolean;
	};
	/** The writable disk. */
	data?: { name: string; sizeMiB?: number };
	mac?: string;
	/** Options that go to createKernel as they are. */
	boot: Pick<CreateKernelOptions, "memoryMiB" | "zram" | "zswap" | "codeCacheMiB" | "cpus" | "cmdline" | "usb" | "consoleSize">;
	/** Drop the page cache when it is larger than this (0: never). */
	guestCacheMiB?: number;
	/** Ignore and delete the snapshot. */
	fresh?: boolean;
	/** Do not ask VmHooks.source: its machine could not be loaded. */
	noSource?: boolean;
	/** Fetch the rest of the image, also in this worker (Machine.fetchRest). */
	rest?: boolean;
	/** The program of the guest that stays and answers (agent.ts). */
	agent: { file: string; args: string[] };
	/** The kernel can save a stopped program (podos patch linux/0005): do not refuse it. */
	savesStopped?: boolean;
	/** Code of the guest that was translated ahead of time (aot/), for a kernel and an SDK that take it. */
	packs?: WebAssembly.Module[];
	/** Plain data for the hooks of the worker. */
	extra?: unknown;
}

/** A disk that the worker's own code opened. */
export interface HostDisk extends BlockDevice {
	/** Bytes that the disk takes in the storage of the browser. */
	readonly storedBytes?: number;
	close?(): void;
}

/** What another entry of the worker can put in place of the parts here (serve-vm.ts). */
export interface VmHooks {
	/** Open the writable disk. Default: the OpfsDisk of the SDK. The disk must obey GuardedDisk. */
	openData?(cfg: VmConfig, log: (m: string) => void): Promise<HostDisk>;
	/** More devices and other options of createKernel. They must be the same at each start, because a snapshot fits only the same devices. */
	options?(cfg: VmConfig, restored: boolean, saved?: unknown): Partial<CreateKernelOptions>;
	/** The kernel runs: it was booted or restored. */
	started?(vm: Vm, restored: boolean): void;
	/** The guest stands still for a save. Another worker can go on with it, so what is only in the memory of this one must go to its place now. An error stops the save. The result (plain data) is in the saved machine, and options() gets it. */
	parked?(): Promise<unknown>;
	/** Disks after the writable one. */
	moreDisks?(cfg: VmConfig, log: (m: string) => void): Promise<HostDisk[]>;
	/** Where the bytes of the image come from. Default: one file at VmConfig.image.url. */
	imageSource?(cfg: VmConfig): ImageSource;
	/** Asked when the snapshot file does not match. The answer goes through the same rule. */
	source?(cfg: VmConfig, now: MachineNow): Promise<MachineSource | null>;
}

export interface BootReport {
	/** "source": the memory came from VmHooks.source. */
	how: "resumed" | "booted" | "source";
	/** Why the snapshot was not used. */
	why?: Differs;
	ms: number;
	/** The parts: files open, disks open, kernel ready. */
	openMs: number;
	load?: LoadStats;
	savedAt?: number;
	/** After a resume: the page at the time of the save. */
	page?: PageState;
}

export interface FreezeOptions {
	/** Save the page cache of the guest too. */
	keepCaches?: boolean;
	page?: () => PageState;
	/** There is little time (SnapFile, SaveOptions). */
	quick?: boolean;
}

export interface FreezeReport extends SaveStats {
	/** The time from the call to the moment the guest was parked. */
	parkMs: number;
	/** The time to read the file back and compare its checksums. */
	verifyMs: number;
	tries: number;
}

export interface VmStats {
	guest: GuestMem | null;
	/**
	 * Bytes of guest memory that the renderer holds, and that a compacted
	 * machine needs. Both are estimates from the guest's counters: the first
	 * is the largest use since the boot or resume, because a page that was
	 * used once stays; the second is the use now without the page cache.
	 */
	peakUsed: number;
	needed: number;
	wasmBytes: number;
	image: ImageStats | null;
	/** Bytes that the data disk has in files. */
	dataBytes: number;
	/** The part of the last second in which the guest ran, 0 to 1. */
	busy: number;
	/** performance.timeOrigin based time since when the guest has been quiet, or null. */
	quietSince: number | null;
	sessions: number;
	frames: number;
	jitBytes: number;
	/** The snapshot file still matches the disks: a new start would resume from it. */
	saved: boolean;
	/** The last save is also as new as the guest: it only waited since then. */
	fresh: boolean;
	/** The whole image is here, so Linux needs no server for it. */
	offline: boolean;
}
